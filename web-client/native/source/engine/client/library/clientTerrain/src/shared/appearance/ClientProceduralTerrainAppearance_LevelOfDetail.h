// ======================================================================
//
// ClientProceduralTerrainAppearance_LevelOfDetail.h
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#ifndef INCLUDED_ClientProceduralTerrainAppearance_LevelOfDetail_H
#define INCLUDED_ClientProceduralTerrainAppearance_LevelOfDetail_H

// ======================================================================

#include "clientTerrain/ClientProceduralTerrainAppearance.h"
#include "sharedTerrain/TerrainQuadTree.h"

#include <vector>

class Object;
class Volume;

// ======================================================================

struct ClientProceduralTerrainAppearance::LevelOfDetail
{
	static void   install ();

	explicit LevelOfDetail (ClientProceduralTerrainAppearance& cpta);
	~LevelOfDetail ();

	void          removeAllObjectsFromWorld (TerrainQuadTree::Node* node) const;
	bool          selectActualLevelOfDetail (const Camera* camera, const Object* referenceObject, const Volume* frustum, TerrainQuadTree::Node* node);

	void          setUseHeightBias (bool useHeightBias);
	bool          getUseHeightBias () const;
	void          setThreshold (float threshold);
	static float  getThreshold ();
	void          setHeightBiasMax (int heightBiasMax);
	int           getHeightBiasMax () const;
	void          setHeightBiasFactor (float heightBiasFactor);
	float         getHeightBiasFactor () const;
	void          setForceHighThreshold (float forceHighThreshold);
	static float  getForceHighThreshold ();
	void          setDirty (bool dirty);
	bool          isDirty () const;
	const ChunkRequestInfoList& getChunkRequestInfoList () const;
	bool          isGoodEnoughToPlay () const;

private:

	LevelOfDetail ();
	LevelOfDetail (const LevelOfDetail &);
	LevelOfDetail & operator= (const LevelOfDetail &);

	int           requestSubNodeChunks (const TerrainQuadTree::Node & node, int priority);
	bool          attemptSplit (TerrainQuadTree::Node * nw);
	bool          processSplitList ();
	bool          isLastSelectionCurrent (const Vector & position, float buildRadiusSquared, const TerrainQuadTree::Node * node) const;
	void          refreshRequestPriorities ();
	int           computeRequestPriority (const TerrainQuadTree::Node & node, bool inFrustum) const;
	struct Block;
	enum BlockState
	{
		BS_none,     // not reached: under a coarser tile
		BS_selected, // drawn as one tile, or coarser than asked for while its children are built
		BS_outside,  // outside the build range
		BS_split
	};

	void          prepareNodes (TerrainQuadTree::Node * node, int blockLevel);
	int           getBlockLevel (int size) const;
	Block *       getBlock (const TerrainQuadTree::Node & node, int blockLevel);
	void          setBlockState (const TerrainQuadTree::Node & node, BlockState state);
	bool          isBlockUnchanged (const TerrainQuadTree::Node * node, int blockLevel);
	void          chooseKeptBlocks (int blockLevel);
	void          collectLargestBlocks ();
	float         getSplitDistance (int size);
	float         adjustFarDetail (float levelOfDetail) const;
	int           computeDesiredLevelOfDetail (TerrainQuadTree::Node & snode, float & closeness);

private:

	typedef ClientProceduralTerrainAppearance::ClientChunk ClientChunk;
	typedef std::vector<TerrainQuadTree::Node *> SplitList;

	// The requests one node made, and what their priority came from.
	struct RequestGroup
	{
		const TerrainQuadTree::Node * m_node;
		float m_closeness;
		int m_count;
	};
	typedef std::vector<RequestGroup> RequestGroupList;

	// Subtrees of these sizes keep their last selection for as long as nothing that decides it has changed.
	enum { cs_blockLevels = 4, cs_smallestBlock = 8 };

	struct Block
	{
		TerrainQuadTree::Node * m_node;
		Vector   m_position;   // reference position of the last full look at the nodes below
		float    m_slack;      // how far that position can move before one of their decisions can change
		unsigned m_selection;  // selection that set m_state
		unsigned m_opened;     // last selection that looked below
		unsigned m_kept;       // last selection that kept what was there
		uint8    m_state;
		uint8    m_lastState;  // state in the selection before
		bool     m_complete;   // no requests below
	};
	typedef std::vector<Block> BlockList;
	typedef std::vector<Block *> BlockPointerList;

	ClientProceduralTerrainAppearance& m_cpta;
	ChunkRequestInfoList* m_chunkRequestInfoList;
	const Object*    m_referenceObject;
	const Volume*    m_frustum;
	bool             m_dirty;
	float            m_buildRadiusSquared;
	SplitList        m_currentSplitList;
	SplitList        m_nextSplitList;
	float            m_thresholdInternal;
	int              m_heightBiasThresholdInternal;
	float            m_forceHighRange;
	float            m_forceHighRangeSquared;

	// What the last selection was made from, and its answer.
	const TerrainQuadTree::Node * m_lastNode;
	unsigned         m_lastChangeCount;
	Vector           m_lastPosition;
	float            m_lastBuildRadiusSquared;
	bool             m_lastUseDistance2d;
	bool             m_lastComplete;
	RequestGroupList m_requestGroups;
	int              m_urgentRequests; // of the last selection: RO_close and before. -1: none yet

	BlockList        m_blocks [cs_blockLevels];        // the whole map, by position
	BlockPointerList m_currentBlocks [cs_blockLevels]; // those this selection may have to look into
	int              m_blocksPerSide [cs_blockLevels];
	TerrainQuadTree::Node * m_blocksNode;        // the map they are for
	int              m_blockOrigin;
	int              m_largestBlock;                   // level
	float            m_buildRadius;
	unsigned         m_selection;
	unsigned         m_previousChangeCount;
	bool             m_mayKeepBlocks;
	float            m_splitDistance [16]; // by log2 of the size; negative until asked for

	static bool      ms_useHeightBias;
	static float     ms_forceHighThreshold;
	static float     ms_forceHighRange;
	static float     ms_forceHighRangeSquared;
	static float     ms_threshold;
	static float     ms_heightBiasFactor;
	static int       ms_heightBiasMax;
};

// ======================================================================

#endif

