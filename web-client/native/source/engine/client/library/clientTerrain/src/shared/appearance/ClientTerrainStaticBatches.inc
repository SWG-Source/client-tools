// ======================================================================
// ClientTerrainStaticBatches.cpp  (browser build only, see the header)
// ======================================================================
#include "clientTerrain/FirstClientTerrain.h"
#if defined(PLATFORM_WASM)
#include "clientTerrain/ClientTerrainStaticBatches.h"

#include "clientGraphics/DynamicIndexBuffer.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/Shader.h"
#include "clientGraphics/ShaderPrimitive.h"
#include "clientGraphics/StaticIndexBuffer.h"
#include "clientGraphics/StaticShader.h"
#include "clientGraphics/StaticVertexBuffer.h"
#include "clientGraphics/SystemIndexBuffer.h"
#include "clientGraphics/VertexBufferDescriptor.h"
#include "clientGraphics/VertexBufferIterator.h"
#include "sharedObject/Appearance.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedMath/PackedArgb.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include "sharedTerrain/TerrainObject.h"

#include "clientGraphics/Camera.h"
#include "sharedMath/Sphere.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <map>
#include <pthread.h>


// Graphics layer: copy into the buffer and upload just this range. Weak: without it the original route is used, because
// uploading a whole page for each new set is what made turning slower in the first version.
extern "C" double emscripten_get_now(void);
extern "C" __attribute__((weak)) bool swgWebUpdateVertices(StaticVertexBuffer const &vb, int firstVertex, int count, void const *data);

namespace ClientTerrainStaticBatchesNamespace
{
	typedef ClientTerrainStaticBatches::Primitive Primitive;
	typedef ClientTerrainStaticBatches::Tiles Tiles;

	int const cs_tileVertices = 9;
	int const cs_maximumPageTiles = 7281; // 9 * 7281 = 65529, so no index reaches 65535 (primitive restart)
	int const cs_maximumSets = 4;
	int const cs_batchBytes = 256 * 1024; // sets packed one after the other are sent together up to this size
	int s_pageTiles = 4096;
	// Time for packing in one frame. A set that has to wait is drawn by the original route until its turn.
	float s_packMilliseconds = 1.f;
	int const cs_lists = 3; // passes with different views of the same page: main view, reflection, one more


	struct Page;
	struct Group;

	// 64 bytes: thousands of them are looked at in each picture, spread over the memory, so each line that has to be fetched counts.
	struct Block
	{
		Shader const *shader;
		Group *group;  // where it is drawn, with its page; the same for its whole life
		unsigned long long version; // unique for this content and these fans
		unsigned stitch;
		unsigned seen;  // s_round when it was last queued
		int first;   // tile
		int tiles;
		std::vector<Index> indices;
	};

	// The joined index list of everything one pass shows. One upload for the pass, none while the view stands still.
	struct List
	{
		StaticIndexBuffer *ib;
		unsigned used;
		std::vector<unsigned long long> last;
	};

	// Pages are kept by vertex layout only. Any material with this layout can use one, so that neighbouring materials
	// draw from the same buffer. A material goes on filling the page it used last (s_home).
	struct Page
	{
		int sets;
		int number;    // creation order
		int capacity;
		int used;
		std::vector<std::pair<int,int> > holes; // (first tile, tiles), sorted, merged
		StaticVertexBuffer *vb;
	};

	// The visible blocks of one material in one page: one draw. A group lives as long as a block names it, so that a
	// picture with thousands of blocks does not search for the group of each of them again.
	struct GroupKey
	{
		Shader const *shader;
		int sets;
		int number;      // of the page
		bool operator<(GroupKey const &o) const
		{
			if (sets != o.sets) return sets < o.sets;
			if (shader != o.shader) return shader < o.shader;
			return number < o.number;
		}
	};
	struct Group
	{
		GroupKey key;
		Page *page;
		int owners;      // blocks that name it
		unsigned round;  // s_round for which 'place' holds
		int place;       // in s_groups
		int rank;        // place among all groups in drawing order, while s_ranked
	};
	// A group in this pass.
	struct Shown
	{
		Group const *group;
		int blocks;
		int indices;     // of those blocks, and where they begin among s_blocks: both set by draw()
		int first;
		explicit Shown(Group const *g) : group(g), blocks(0), indices(0), first(0) {}
	};
	typedef std::map<GroupKey, Group *> AllGroups;
	typedef std::vector<Shown> Groups;
	// What draw() needs of a block, noted while the block is at hand, so that draw() does not have to fetch each of them again.
	struct Piece
	{
		Block const *block;
		unsigned long long version;
		Index const *indices;
		int count;
		int place; // of its group in s_groups
		Piece() {}
		Piece(Block const *b, int p) : block(b), place(p) { read(); }
		void read() { version = block->version; count = static_cast<int>(block->indices.size()); indices = count ? &block->indices[0] : 0; }
	};
	typedef std::vector<Piece> Pieces;
	typedef std::map<Shader const *, Page *> Homes;

	struct UV { float u, v; };
	UV const cs_vid[cs_tileVertices] =
	{
		{0.5f,0.5f},{0.f,0.5f},{0.f,0.f},{0.5f,0.f},{1.f,0.f},{1.f,0.5f},{1.f,1.f},{0.5f,1.f},{0.f,1.f}
	};

	typedef std::vector<Page *> Pages;

	bool s_enabled;
	unsigned s_refusals = 1; // uploads that were refused, plus 1
	bool s_trace;
	UV s_rotated[4][cs_tileVertices];
	bool s_pageOrder;
	Pages *s_pages; // [cs_maximumSets + 1], by number of texture coordinate sets
	Homes *s_homes; // the same
	AllGroups *s_allGroups; // in drawing order: texture set count, shader, page
	bool s_ranked;
	int s_ranks;
	// This pass. In a few lists, not one for each group: they are used again in each picture and stay in the cache.
	Groups *s_groups;  // as they came
	Pieces *s_queued;  // as they came
	bool s_readAgain;  // a block has changed after it was queued
	Pieces *s_blocks; // in drawing order, made by draw()
	std::vector<int> *s_order; // places of s_groups in drawing order, made by draw()
	int s_pageNumber;
	int s_pageFrame = -1;
	bool s_pageRefused; // a set found no room and this frame already has its new page
	std::vector<ShaderPrimitive *> *s_nodes;
	std::vector<ClientTerrainStaticBatches::Blocks *> *s_released;
	pthread_mutex_t s_releasedMutex = PTHREAD_MUTEX_INITIALIZER;
	DynamicIndexBuffer *s_dynamicIndexBuffer;
	List s_lists[cs_lists];
	std::vector<unsigned long long> *s_now; // what this pass shows, in drawing order
	unsigned long long s_version;
	unsigned s_round = 1;
	int s_buildFrame = -1;
	double s_buildMilliseconds;

	typedef std::multimap<Shader const *, ClientProceduralTerrainAppearance::ShaderSet const *> Waiting;
	Waiting *s_waiting; // sets in the world that are not packed yet, by material so that one frame touches few pages
	// Where each of them stands there. Thousands wait with the same material, and each one that comes or goes used to be
	// compared with all of them: exchanging the ground took more than 10 s.
	typedef std::map<std::pair<ClientProceduralTerrainAppearance::ShaderSet const *, Shader const *>, Waiting::iterator> Places;
	Places *s_places;
	pthread_mutex_t s_waitingMutex = PTHREAD_MUTEX_INITIALIZER;

	struct Counts { unsigned sets, tiles, draws, reused, copied, packed; } s_counts;

	// For the game test: swg_ground_counters() below. Totals since the start unless the name says otherwise.
	enum Counter
	{
		C_frame, C_drawnSets, C_waitedSets, C_packedTiles, C_uploads, C_uploadBytes, C_stitches, C_pages, C_pageBytes,
		C_waitingNow, C_packMicrosecondsLast, C_packMicrosecondsMost, C_framesOverBudget, C_indexUploads, C_indexReused,
		C_draws, C_pagesCreated, C_count
	};
	unsigned s_counters[C_count];

	// Blocks written to a page but not sent to the card yet, for each layout. They follow each other in the page.
	struct Pending
	{
		Page *page;
		int first, tiles;
		std::vector<unsigned char> data;
		std::vector<Block *> blocks;
	} *s_pending;

	// Adds the time spent in a scope to this frame's packing time.
	struct PackTime
	{
		double start;
		PackTime() : start(emscripten_get_now()) {}
		~PackTime() { s_buildMilliseconds += emscripten_get_now() - start; }
	};

	bool mayPack()
	{
		if (s_buildFrame != Graphics::getFrameNumber())
		{
			s_buildFrame = Graphics::getFrameNumber();
			unsigned const spent = static_cast<unsigned>(s_buildMilliseconds * 1000.);
			s_counters[C_packMicrosecondsLast] = spent;
			s_counters[C_packMicrosecondsMost] = std::max(s_counters[C_packMicrosecondsMost], spent);
			if (s_buildMilliseconds > s_packMilliseconds)
				++s_counters[C_framesOverBudget];
			++s_counters[C_frame];
			s_buildMilliseconds = 0;
		}
		return s_buildMilliseconds < s_packMilliseconds;
	}

	int stride(int sets) { return 28 + 8 * sets; }

	VertexBufferFormat makeFormat(int sets)
	{
		VertexBufferFormat format;
		format.setPosition();
		format.setNormal();
		format.setColor0();
		format.setNumberOfTextureCoordinateSets(sets);
		for (int i = 0; i < sets; ++i)
			format.setTextureCoordinateSetDimension(i, 2);
		return format;
	}

	bool compatible(VertexBufferDescriptor const *d, int sets)
	{
		if (!d || d->offsetPosition != 0 || d->offsetNormal != 12 || d->offsetColor0 != 24 || d->vertexSize != stride(sets))
			return false;
		for (int k = 0; k < sets; ++k)
			if (d->offsetTextureCoordinateSet[k] != 28 + 8 * k)
				return false;
		return true;
	}

	// The same nine vertices ClientTerrainSorter writes for this tile and shader.
	void packTile(unsigned char *dest, Primitive const &p, int sets)
	{
		for (int j = 0; j < cs_tileVertices; ++j)
		{
			UV uv = { cs_vid[j].u * p.getBaseUvScale(), cs_vid[j].v * p.getBaseUvScale() };
			std::memcpy(dest, p.getPositionList() + j, 12);
			std::memcpy(dest + 12, p.getNormalList() + j, 12);
			std::memcpy(dest + 24, p.getColorList() + j, 4);
			std::memcpy(dest + 28, &uv, 8);
			for (int k = 1; k < sets; ++k)
				std::memcpy(dest + 28 + 8 * k, &s_rotated[p.getRotationType()[k]][j], 8);
			dest += stride(sets);
		}
	}

	bool take(Page &page, int tiles, int &first)
	{
		for (size_t i = 0; i < page.holes.size(); ++i)
			if (page.holes[i].second >= tiles)
			{
				first = page.holes[i].first;
				page.holes[i].first += tiles;
				page.holes[i].second -= tiles;
				if (!page.holes[i].second)
					page.holes.erase(page.holes.begin() + i);
				page.used += tiles;
				return true;
			}
		return false;
	}

	void give(Page &page, int first, int tiles)
	{
		size_t i = 0;
		while (i < page.holes.size() && page.holes[i].first < first)
			++i;
		page.holes.insert(page.holes.begin() + i, std::make_pair(first, tiles));
		if (i + 1 < page.holes.size() && page.holes[i].first + page.holes[i].second == page.holes[i + 1].first)
		{
			page.holes[i].second += page.holes[i + 1].second;
			page.holes.erase(page.holes.begin() + i + 1);
		}
		if (i > 0 && page.holes[i - 1].first + page.holes[i - 1].second == page.holes[i].first)
		{
			page.holes[i - 1].second += page.holes[i].second;
			page.holes.erase(page.holes.begin() + i);
		}
		page.used -= tiles;
	}

	void destroy(Page *page)
	{
		s_counters[C_pageBytes] -= unsigned(page->capacity) * cs_tileVertices * stride(page->sets);
		--s_counters[C_pages];
		delete page->vb;
		delete page;
	}

	// Pages have one size and never move, so nothing is copied when the ground changes. One new page in a frame at most.
	Page *createPage(int sets, int tiles)
	{
		if (s_pageFrame == Graphics::getFrameNumber())
		{
			s_pageRefused = true;
			return 0;
		}
		int const capacity = std::max(tiles, s_pageTiles);
		StaticVertexBuffer *const vb = new StaticVertexBuffer(makeFormat(sets), capacity * cs_tileVertices);
		vb->lock();
		VertexBufferReadWriteIterator const v = vb->begin();
		bool const ok = v.getDataPointer() && compatible(v.getDescriptor(), sets);
		vb->unlock(); // makes the buffer; tiles are written before an index names them
		if (!ok)
		{
			delete vb;
			return 0;
		}
		s_pageFrame = Graphics::getFrameNumber();
		Page *const page = new Page;
		page->sets = sets;
		page->number = ++s_pageNumber;
		page->capacity = capacity;
		page->used = 0;
		page->holes.push_back(std::make_pair(0, capacity));
		page->vb = vb;
		s_pages[sets].push_back(page);
		s_counters[C_pageBytes] += unsigned(capacity) * cs_tileVertices * stride(sets);
		++s_counters[C_pages];
		++s_counters[C_pagesCreated];
		return page;
	}

	// The page this material used last, else the emptiest one with room, else a new one.
	Page *findPlace(int sets, Shader const *shader, int tiles, int &first)
	{
		Homes::iterator const home = s_homes[sets].find(shader);
		if (home != s_homes[sets].end() && take(*home->second, tiles, first))
			return home->second;
		Pages const &pages = s_pages[sets];
		Page *best = 0;
		for (size_t i = 0; i < pages.size(); ++i)
			if (!best || pages[i]->capacity - pages[i]->used > best->capacity - best->used)
				best = pages[i];
		if (!best || !take(*best, tiles, first))
		{
			best = createPage(sets, tiles);
			if (!best || !take(*best, tiles, first))
				return 0;
		}
		s_homes[sets][shader] = best;
		return best;
	}

	// Sends what has been packed. When it is refused (lost context) the sets go back to the original route.
	void sendPending(Pending &p)
	{
		if (p.blocks.empty())
			return;
		if (swgWebUpdateVertices(*p.page->vb, p.first * cs_tileVertices, p.tiles * cs_tileVertices, &p.data[0]))
		{
			++s_counters[C_uploads];
			s_counters[C_uploadBytes] += static_cast<unsigned>(p.data.size());
		}
		else
			for (size_t i = 0; i < p.blocks.size(); ++i)
			{
				p.blocks[i]->version = 0;
				p.blocks[i]->indices.clear();
				s_readAgain = true;
				++s_refusals;
			}
		p.blocks.clear();
		p.data.clear();
	}

	void sendPending()
	{
		for (int i = 0; i <= cs_maximumSets; ++i)
			sendPending(s_pending[i]);
	}

	// Room for the vertices of a block, sent with the next sendPending().
	unsigned char *append(Block &block, int sets)
	{
		Pending &p = s_pending[sets];
		size_t const bytes = size_t(block.tiles) * cs_tileVertices * stride(sets);
		if (!p.blocks.empty() && (p.page != block.group->page || p.first + p.tiles != block.first || p.data.size() + bytes > size_t(cs_batchBytes)))
			sendPending(p);
		if (p.blocks.empty())
		{
			p.page = block.group->page;
			p.first = block.first;
			p.tiles = 0;
		}
		p.tiles += block.tiles;
		p.blocks.push_back(&block);
		size_t const at = p.data.size();
		p.data.resize(at + bytes);
		return &p.data[at];
	}

	void writeIndices(Block &block, Tiles const &tiles)
	{
		block.indices.clear();
		for (size_t i = 0; i < tiles.size(); ++i)
		{
			SystemIndexBuffer const *const fan = tiles[i]->getIndexBuffer();
			Index const *const source = fan->beginReadOnly();
			int const base = (block.first + static_cast<int>(i)) * cs_tileVertices;
			for (int k = 0; k < fan->getNumberOfIndices(); ++k)
				block.indices.push_back(static_cast<Index>(base + source[k]));
		}
		block.version = ++s_version;
		if (block.seen == s_round)
			s_readAgain = true;
	}

	class Node : public ShaderPrimitive
	{
	public:
		Node(Shader const *shader, Page const &page, HardwareIndexBuffer const &ib, int first, int count) : ShaderPrimitive(), m_shader(shader), m_page(page), m_ib(ib), m_first(first), m_count(count)
		{
			m_shader->fetch();
			m_shader->prepareToView();
		}
		virtual ~Node() { m_shader->release(); }
		virtual const Vector getPosition_w() const { return Vector::zero; }
		virtual float getDepthSquaredSortKey() const { return 0.f; }
		virtual int getVertexBufferSortKey() const { return s_pageOrder ? m_page.number : 0; }
		virtual const StaticShader &prepareToView() const { return m_shader->prepareToView(); }
		virtual void prepareToDraw() const;
		virtual void draw() const { Graphics::drawIndexedTriangleList(0, 0, m_page.capacity * cs_tileVertices, m_first, m_count / 3); }
	private:
		Node(Node const &);
		Node &operator=(Node const &);
		Shader const *m_shader;
		Page const &m_page;
		HardwareIndexBuffer const &m_ib;
		int m_first;
		int m_count;
	};

	void Node::prepareToDraw() const
	{
		Graphics::setObjectToWorldTransformAndScale(TerrainObject::getConstInstance()->getAppearance()->getTransform_w(), Vector::xyz111);
		Graphics::setVertexBuffer(*m_page.vb);
		Graphics::setIndexBuffer(m_ib);
	}

	Group *joinGroup(int sets, Shader const *shader, Page *page)
	{
		GroupKey const key = { shader, sets, page->number };
		Group *&group = (*s_allGroups)[key];
		if (!group)
		{
			group = new Group;
			group->key = key;
			group->page = page;
			group->owners = 0;
			group->round = 0;
			group->place = 0;
			group->rank = 0;
			s_ranked = false;
		}
		++group->owners;
		return group;
	}

	// Only while nothing is queued: clear() empties s_groups first.
	void leaveGroup(Group *group)
	{
		if (--group->owners)
			return;
		s_allGroups->erase(group->key);
		delete group;
	}

	// Same material order as the original map walk: texture set count, then shader. Inside a group the order they came in.
	void sortBlocks()
	{
		int const groups = static_cast<int>(s_groups->size());
		if (!s_ranked) // a group has been added; one that goes away only leaves a gap
		{
			int rank = 0;
			for (AllGroups::iterator g = s_allGroups->begin(); g != s_allGroups->end(); ++g)
				g->second->rank = rank++;
			s_ranks = rank;
			s_ranked = true;
		}
		s_order->assign(s_ranks, -1);
		for (int i = 0; i < groups; ++i)
			(*s_order)[(*s_groups)[i].group->rank] = i;
		s_order->erase(std::remove(s_order->begin(), s_order->end(), -1), s_order->end());
		int first = 0;
		for (int i = 0; i < groups; ++i)
		{
			Shown &group = (*s_groups)[(*s_order)[i]];
			group.first = first;
			group.indices = 0;
			first += group.blocks;
		}
		s_blocks->resize(first);
		for (size_t i = 0; i < s_queued->size(); ++i)
		{
			Piece &piece = (*s_queued)[i];
			if (s_readAgain)
				piece.read();
			Shown &group = (*s_groups)[piece.place];
			(*s_blocks)[group.first++] = piece;
			group.indices += piece.count;
		}
		for (int i = 0; i < groups; ++i)
			(*s_groups)[i].first -= (*s_groups)[i].blocks;
		s_readAgain = false;
	}

	void copyIndices(Index *out)
	{
		for (size_t i = 0; i < s_blocks->size(); ++i)
		{
			Piece const &piece = (*s_blocks)[i];
			if (!piece.count)
				continue;
			std::memcpy(out, piece.indices, piece.count * sizeof(Index));
			out += piece.count;
		}
	}

	// The lists of all pages in one buffer. A pass that shows the same blocks as before gets its last buffer back;
	// the first change goes through the dynamic buffer, so a moving camera costs one copy and one upload for each pass.
	HardwareIndexBuffer const *joinIndices(int total)
	{
		s_now->clear();
		for (size_t i = 0; i < s_blocks->size(); ++i)
			s_now->push_back((*s_blocks)[i].version);
		int slot = 0;
		while (slot < cs_lists && s_lists[slot].last != *s_now)
			++slot;
		bool const same = slot < cs_lists;
		if (!same)
		{
			slot = 0;
			for (int i = 1; i < cs_lists; ++i)
				if (s_lists[i].used < s_lists[slot].used)
					slot = i;
		}
		List &list = s_lists[slot];
		list.used = s_round;
		if (!same)
		{
			delete list.ib;
			list.ib = 0;
			list.last = *s_now;
		}
		else if (!list.ib)
		{
			list.ib = new StaticIndexBuffer(total);
			list.ib->lock();
			++s_counters[C_indexUploads];
			copyIndices(list.ib->begin());
			list.ib->unlock();
		}
		if (list.ib)
		{
			++s_counts.reused;
			++s_counters[C_indexReused];
			return list.ib;
		}
		++s_counts.copied;
		++s_counters[C_indexUploads];
		s_dynamicIndexBuffer->lock(total);
		copyIndices(s_dynamicIndexBuffer->begin());
		s_dynamicIndexBuffer->unlock();
		return s_dynamicIndexBuffer;
	}

}
using namespace ClientTerrainStaticBatchesNamespace;

// ======================================================================

// The ground's material and the cloud shadows over it lie side by side; a third shader (a lot being placed) is rare.
class ClientTerrainStaticBatches::Blocks
{
public:
	enum { cs_beside = 2 };
	int beside;
	Block block[cs_beside];
	std::vector<Block *> more; // never moved either: s_pending and the groups name blocks

	Blocks() : beside(0), more() {}
	~Blocks() { for (size_t i = 0; i < more.size(); ++i) delete more[i]; }
	int count() const { return beside + static_cast<int>(more.size()); }
	Block &at(int i) { return i < cs_beside ? block[i] : *more[i - cs_beside]; }
	Block &add()
	{
		if (beside < cs_beside)
			return block[beside++];
		more.push_back(new Block);
		return *more.back();
	}
	Block *find(Shader const *shader)
	{
		for (int i = 0; i < beside; ++i)
			if (block[i].shader == shader)
				return &block[i];
		for (size_t i = 0; i < more.size(); ++i)
			if (more[i]->shader == shader)
				return more[i];
		return 0;
	}

private:
	Blocks(Blocks const &);
	Blocks &operator=(Blocks const &);
};

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::install()
{
	s_enabled = swgWebUpdateVertices && ConfigFile::getKeyBool("ClientTerrain", "terrainStaticBatches", true);
	if (s_enabled) SwgLive::at("terrainStaticBatches", s_enabled);
	s_pageOrder = ConfigFile::getKeyBool("ClientTerrain", "terrainStaticPageOrder", true);
	SwgLive::at("terrainStaticPageOrder", s_pageOrder);
	s_pageTiles = std::min(cs_maximumPageTiles, std::max(64, ConfigFile::getKeyInt("ClientTerrain", "terrainStaticPageTiles", 4096)));
	s_trace = ConfigFile::getKeyBool("ClientTerrain", "terrainStaticTrace", false);
	s_counts = Counts();
	s_packMilliseconds = std::max(0.1f, ConfigFile::getKeyFloat("ClientTerrain", "terrainStaticPackMilliseconds", 1.f));
	s_waiting = new Waiting;
	s_places = new Places;
	s_pages = new Pages[cs_maximumSets + 1];
	s_homes = new Homes[cs_maximumSets + 1];
	s_groups = new Groups;
	s_queued = new Pieces;
	s_blocks = new Pieces;
	s_order = new std::vector<int>;
	s_allGroups = new AllGroups;
	s_ranked = false;
	s_ranks = 0;
	s_pending = new Pending[cs_maximumSets + 1];
	std::memset(s_counters, 0, sizeof(s_counters));
	s_nodes = new std::vector<ShaderPrimitive *>;
	s_released = new std::vector<Blocks *>;
	s_dynamicIndexBuffer = new DynamicIndexBuffer;
	s_now = new std::vector<unsigned long long>;
	for (int i = 0; i < cs_lists; ++i)
	{
		s_lists[i].ib = 0;
		s_lists[i].used = 0;
		s_lists[i].last.clear();
	}
	for (int r = 0; r < 4; ++r)
		for (int j = 0; j < cs_tileVertices; ++j)
			Primitive::getUv(static_cast<ClientProceduralTerrainAppearance::RotationType>(r), j, s_rotated[r][j].u, s_rotated[r][j].v);
}

// ----------------------------------------------------------------------

bool ClientTerrainStaticBatches::enabled()
{
	return s_enabled && s_pages;
}

// ----------------------------------------------------------------------

namespace
{
	void freeReleased()
	{
		std::vector<ClientTerrainStaticBatches::Blocks *> gone;
		pthread_mutex_lock(&s_releasedMutex);
		gone.swap(*s_released);
		pthread_mutex_unlock(&s_releasedMutex);
		for (size_t i = 0; i < gone.size(); ++i)
		{
			for (int k = 0; k < gone[i]->count(); ++k)
			{
				Block *const block = &gone[i]->at(k);
				Page *const page = block->group->page;
				leaveGroup(block->group);
				give(*page, block->first, block->tiles);
				Pages &pages = s_pages[page->sets];
				if (!page->used && pages.size() > 1) // the last page of a layout stays for the next chunk
				{
					Homes &homes = s_homes[page->sets];
					for (Homes::iterator h = homes.begin(); h != homes.end();)
						if (h->second == page)
							homes.erase(h++);
						else
							++h;
					pages.erase(std::find(pages.begin(), pages.end(), page));
					destroy(page);
				}
			}
			delete gone[i];
		}
	}
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::remove()
{
	clear();
	s_enabled = false;
	for (int i = 0; i <= cs_maximumSets; ++i)
		for (size_t k = 0; k < s_pages[i].size(); ++k)
			destroy(s_pages[i][k]);
	for (int i = 0; i < cs_lists; ++i)
	{
		delete s_lists[i].ib;
		s_lists[i].ib = 0;
		std::vector<unsigned long long>().swap(s_lists[i].last);
	}
	delete s_now;
	s_now = 0;
	delete s_dynamicIndexBuffer;
	delete s_nodes;
	delete s_groups;
	delete s_queued;
	delete s_blocks;
	delete s_order;
	for (AllGroups::iterator g = s_allGroups->begin(); g != s_allGroups->end(); ++g)
		delete g->second;
	delete s_allGroups;
	delete[] s_pending;
	delete[] s_homes;
	delete[] s_pages;
	s_dynamicIndexBuffer = 0;
	s_nodes = 0;
	s_groups = 0;
	s_queued = 0;
	s_blocks = 0;
	s_order = 0;
	s_allGroups = 0;
	s_pending = 0;
	s_homes = 0;
	s_pages = 0;
	pthread_mutex_lock(&s_releasedMutex);
	delete s_released;
	s_released = 0;
	pthread_mutex_unlock(&s_releasedMutex);
	pthread_mutex_lock(&s_waitingMutex);
	delete s_waiting;
	s_waiting = 0;
	delete s_places;
	s_places = 0;
	pthread_mutex_unlock(&s_waitingMutex);
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::release(Blocks *const blocks)
{
	if (!blocks)
		return;
	pthread_mutex_lock(&s_releasedMutex);
	if (s_released)
		s_released->push_back(blocks);
	pthread_mutex_unlock(&s_releasedMutex);
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::wait(ClientProceduralTerrainAppearance::ShaderSet const *const set, Shader const *const shader, bool const add)
{
	pthread_mutex_lock(&s_waitingMutex);
	if (s_waiting)
	{
		Places::key_type const key(set, shader);
		Places::iterator const i = s_places->find(key);
		if (add && i == s_places->end())
			s_places->insert(Places::value_type(key, s_waiting->insert(Waiting::value_type(shader, set))));
		else if (!add && i != s_places->end())
		{
			s_waiting->erase(i->second);
			s_places->erase(i);
		}
	}
	pthread_mutex_unlock(&s_waitingMutex);
}

// ----------------------------------------------------------------------
// Uses what is left of this frame's packing time for chunks that have not been seen yet, so that a turn finds them ready.

namespace
{
	void packWaiting()
	{
		while (ClientTerrainStaticBatches::enabled() && mayPack())
		{
			// The lock keeps a set from being deleted by another thread while it is packed.
			pthread_mutex_lock(&s_waitingMutex);
			bool const more = s_waiting && !s_waiting->empty();
			if (more)
			{
				s_pageRefused = false;
				s_waiting->begin()->second->packStatic();
				if (!s_pageRefused)
				{
					Waiting::iterator const first = s_waiting->begin();
					s_places->erase(Places::key_type(first->second, first->first));
					s_waiting->erase(first);
				}
			}
			s_counters[C_waitingNow] = s_waiting ? static_cast<unsigned>(s_waiting->size()) : 0;
			pthread_mutex_unlock(&s_waitingMutex);
			if (!more || s_pageRefused)
				return;
		}
	}
}

// ----------------------------------------------------------------------

namespace
{
	// One more block of this group in this pass. Returns the group's place in s_groups.
	int showGroup(Group &group)
	{
		if (group.round != s_round)
		{
			group.round = s_round;
			group.place = static_cast<int>(s_groups->size());
			s_groups->push_back(Shown(&group));
		}
		++(*s_groups)[group.place].blocks;
		return group.place;
	}

	void count(int const tiles)
	{
		++s_counters[C_drawnSets];
		++s_counts.sets;
		s_counts.tiles += tiles;
	}
}

// ----------------------------------------------------------------------

bool ClientTerrainStaticBatches::queue(Blocks *&blocks, Shader const *const shader, Tiles const &tiles, unsigned const stitch, bool const show)
{
	if (tiles.empty())
		return true;

	Block *block = blocks ? blocks->find(shader) : 0;

	if (!block)
	{
		// Checked before any work: a set that has to wait costs the original route and nothing else.
		if (!mayPack())
		{
			++s_counters[C_waitedSets];
			return false;
		}
		PackTime const time;
		int const count = static_cast<int>(tiles.size());
		int const sets = tiles[0]->getNumberOfTextureCoordinateSets();
		if (count > cs_maximumPageTiles || sets < 1 || sets > cs_maximumSets)
			return false;
		for (int i = 0; i < count; ++i)
		{
			if (tiles[i]->getNumberOfTextureCoordinateSets() != sets || !tiles[i]->getIndexBuffer())
				return false;
			for (int k = 1; k < sets; ++k)
				if (static_cast<unsigned>(tiles[i]->getRotationType()[k]) >= 4u)
					return false;
		}

		int first = 0;
		Page *const page = findPlace(sets, shader, count, first);
		if (!page)
			return false;

		if (!blocks)
			blocks = new Blocks;
		block = &blocks->add();
		block->shader = shader;
		block->group = joinGroup(sets, shader, page);
		block->first = first;
		block->tiles = count;
		block->stitch = stitch;
		block->version = 0;
		block->seen = 0;
		unsigned char *const data = append(*block, sets);
		for (int i = 0; i < count; ++i)
			packTile(data + size_t(i) * cs_tileVertices * stride(sets), *tiles[i], sets);
		writeIndices(*block, tiles);
		s_counts.packed += count;
		s_counters[C_packedTiles] += count;
	}
	else if (block->stitch != stitch && block->version)
	{
		// Neighbours changed size. This only rewrites the set's short index list, which is cheaper than one trip over the
		// original route, so it is never put off. Its time still counts, so fewer new sets are packed in such a frame.
		PackTime const time;
		++s_counters[C_stitches];
		block->stitch = stitch;
		writeIndices(*block, tiles);
	}

	if (!block->version) // the upload was refused, for example with a lost context
		return false;

	if (!show)
		return true;

	// Once for each draw.
	if (block->seen == s_round)
		return true;
	block->seen = s_round;

	s_queued->push_back(Piece(block, showGroup(*block->group)));
	count(block->tiles);
	return true;
}

// ----------------------------------------------------------------------

class ClientTerrainStaticBatches::Record
{
public:
	struct Known
	{
		Piece piece;
		Group *group;
		int tiles;
	};
	struct Set
	{
		Vector center;
		float radius;
		unsigned seen;  // s_round when it was last queued; while a set is known, this holds and not Block::seen
		int known;      // how many of 'known' hold: the ground and, with clouds, their shadows; -1: ask the set
		Known piece[2];
	};

	int sets;
	unsigned refusals;
	Shader const *cloud;
	bool empty;         // nothing is known
	Set *set() { return reinterpret_cast<Set *>(this + 1); }
};

// ----------------------------------------------------------------------

ClientTerrainStaticBatches::Record *ClientTerrainStaticBatches::makeRecord(int const sets)
{
	Record *const record = static_cast<Record *>(operator new(sizeof(Record) + sizeof(Record::Set) * sets));
	record->sets = sets;
	record->refusals = s_refusals;
	record->cloud = 0;
	record->empty = true;
	for (int i = 0; i < sets; ++i)
		record->set()[i].known = -1;
	return record;
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::deleteRecord(Record *const record)
{
	operator delete(record);
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::forget(Record *const record)
{
	if (!record || record->empty)
		return;
	record->empty = true;
	for (int i = 0; i < record->sets; ++i)
	{
		Record::Set &set = record->set()[i];
		// Drawn again in the same pass by queue(): it has to know. Blocks go only between two passes.
		if (set.known > 0 && set.seen == s_round)
			for (int k = 0; k < set.known; ++k)
				const_cast<Block *>(set.piece[k].piece.block)->seen = s_round;
		set.known = -1;
	}
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::learn(Record &record, int const index, Blocks *const blocks, Shader const *const shader, Tiles const &tiles, unsigned const stitch, Sphere const &sphere)
{
	if (!blocks || tiles.empty() || record.refusals != s_refusals || record.cloud == shader)
		return;
	Record::Set &set = record.set()[index];
	Shader const *const shaders[2] = { shader, record.cloud };
	int const pieces = record.cloud ? 2 : 1;
	for (int k = 0; k < pieces; ++k)
	{
		Block *const block = blocks->find(shaders[k]);
		if (!block || !block->version || block->stitch != stitch || (block->seen == s_round) != (blocks->find(shader)->seen == s_round))
			return;
		set.piece[k].piece = Piece(block, 0);
		set.piece[k].group = block->group;
		set.piece[k].tiles = block->tiles;
	}
	set.center = sphere.getCenter();
	set.radius = sphere.getRadius();
	set.seen = blocks->find(shader)->seen;
	set.known = pieces;
	record.empty = false;
}

// ----------------------------------------------------------------------

int ClientTerrainStaticBatches::queueKnown(Record &record, int index, Shader const *const cloud, Camera const &camera)
{
	if (record.cloud != cloud || record.refusals != s_refusals)
	{
		forget(&record);
		record.cloud = cloud;
		record.refusals = s_refusals;
	}
	for (; index < record.sets; ++index)
	{
		Record::Set &set = record.set()[index];
		if (set.known < 0)
			break;
		if (!camera.testVisibility_w(Sphere(set.center, set.radius)))
			continue;
		ClientTerrainSorter::noteLights();
		if (set.seen == s_round)
			continue;
		set.seen = s_round;
		for (int k = 0; k < set.known; ++k)
		{
			Record::Known &known = set.piece[k];
			known.piece.place = showGroup(*known.group);
			s_queued->push_back(known.piece);
			count(known.tiles);
		}
	}
	return index;
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::draw(ShaderPrimitiveSorter::LightBitSet const &lights)
{
	{
		PackTime const time;
		sendPending();
	}
	sortBlocks();
	int total = 0;
	for (size_t i = 0; i < s_groups->size(); ++i)
		total += (*s_groups)[i].indices;
	if (!total)
		return;
	HardwareIndexBuffer const *const ib = joinIndices(total);
	int first = 0;
	for (size_t i = 0; i < s_order->size(); ++i)
	{
		Shown const &group = (*s_groups)[(*s_order)[i]];
		int const count = group.indices;
		if (!count)
			continue;
		Node *const node = new Node(group.group->key.shader, *group.group->page, *ib, first, count);
		first += count;
		s_nodes->push_back(node);
		ShaderPrimitiveSorter::add(*node, lights);
		++s_counts.draws;
		++s_counters[C_draws];
	}
}

// ----------------------------------------------------------------------

void ClientTerrainStaticBatches::clear()
{
	for (size_t i = 0; i < s_nodes->size(); ++i)
		delete (*s_nodes)[i];
	s_nodes->clear();
	s_groups->clear();
	s_queued->clear();
	s_blocks->clear();
	s_readAgain = false;
	++s_round;
	sendPending(); // before a block it names can go
	freeReleased();
	packWaiting();
	{
		PackTime const time;
		sendPending();
	}


	if (s_trace)
	{
		static int s_last = 0;
		int const frame = Graphics::getFrameNumber();
		if (frame - s_last >= 60)
		{
			size_t pages = 0, bytes = 0, used = 0;
			for (int i = 0; i <= cs_maximumSets; ++i)
				for (size_t k = 0; k < s_pages[i].size(); ++k)
				{
					++pages;
					bytes += size_t(s_pages[i][k]->capacity) * cs_tileVertices * stride(i);
					used += size_t(s_pages[i][k]->used) * cs_tileVertices * stride(i);
				}
			std::fprintf(stderr, "[terrain-static] frames=%d sets=%u tiles=%u draws=%u reused=%u copied=%u packedTiles=%u pages=%u bytes=%u used=%u\n",
				frame - s_last, s_counts.sets, s_counts.tiles, s_counts.draws, s_counts.reused, s_counts.copied, s_counts.packed,
				unsigned(pages), unsigned(bytes), unsigned(used));
			s_counts = Counts();
			s_last = frame;
		}
	}
}

// ----------------------------------------------------------------------
// For the game test: C_count numbers in the order of the enum Counter. swg_ground_counters() returns their address.

extern "C" __attribute__((used, visibility("default"), export_name("swg_ground_counters"))) unsigned const *swg_ground_counters()
{
	return s_counters;
}
#endif
