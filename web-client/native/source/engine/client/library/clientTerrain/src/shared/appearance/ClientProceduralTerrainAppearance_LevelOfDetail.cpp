// ======================================================================
//
// ClientProceduralTerrainAppearance_LevelOfDetail.cpp
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#include "clientTerrain/FirstClientTerrain.h"
#include "clientTerrain/ClientProceduralTerrainAppearance_LevelOfDetail.h"

#include "clientGraphics/Graphics.h"
#include "clientGraphics/Camera.h"
#include "clientTerrain/ClientProceduralTerrainAppearance_ClientChunk.h"
#include "clientTerrain/ClientRadialFloraManager.h"
#include "clientTerrain/ConfigClientTerrain.h"
#include "sharedDebug/PerformanceTimer.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/VoidBindSecond.h"
#include "sharedFoundation/VoidMemberFunction.h"
#include "sharedObject/Object.h"
#include "sharedTerrain/ConfigSharedTerrain.h"
#include "sharedTerrain/ProceduralTerrainAppearanceTemplate.h"
#include "sharedTerrain/TerrainObject.h"
#include "sharedUtility/LocalMachineOptionManager.h"
#include "sharedFoundation/JobTrace.h"
#include "sharedFoundation/Os.h"

#include <algorithm>
#include <map>
#include <vector>

// ======================================================================

namespace ClientProceduralTerrainAppearanceNamespace
{	
	const float ms_sqrt_2 = sqrt (2.f);

	typedef ClientProceduralTerrainAppearance::ClientChunk ClientChunk;

	//-------------------------------------------------------------------

	// Areas whose drawn tile changes in the running selection. Plants take
	// their height and kind from the drawn tile. Used by one thread only.
	std::vector<Rectangle2d>* ms_shownAreas = 0;

	void noteShownArea(ClientChunk const * const chunk)
	{
		if (ms_shownAreas)
		{
			Vector const & a = chunk->getBoxExtent().getMin();
			Vector const & b = chunk->getBoxExtent().getMax();
			ms_shownAreas->push_back(Rectangle2d(a.x, a.z, b.x, b.z));
		}
	}

	//-------------------------------------------------------------------

	void selectChunkForRender(TerrainQuadTree::Node* node)
	{
		if (node->getChunk ())
		{
			ClientChunk *chunk = safe_cast<ClientChunk*>(node->getChunk());
			if (ms_shownAreas && !chunk->isObjectInWorld())
				noteShownArea(chunk);
			chunk->addObjectToWorld();
		}
		node->setSelectedForRender(true);
	}

	//-------------------------------------------------------------------

	void deselectChunkForRender(TerrainQuadTree::Node* node)
	{
		if (node->getChunk ())
		{
			ClientChunk *chunk = safe_cast<ClientChunk*>(node->getChunk());
			chunk->removeObjectFromWorld ();
		}
		node->setSelectedForRender(false);
	}

	//-------------------------------------------------------------------
	
	void deselectChildChunksForRender(TerrainQuadTree::Node* node)
	{
		for (int i = 0; i < 4; ++i)
		{
			TerrainQuadTree::Node *child = node->getSubNode(i);
			if (child)
			{
				deselectChunkForRender(child);
				deselectChildChunksForRender(child);
			}
		}
	}

	//-------------------------------------------------------------------

	void cleanupSubNodeChunks(TerrainQuadTree::Node& node)
	{
		//-- delete some subnodes in a cleanup pass
		if (node.getSize() > 2 && node.getNumberOfChunks() > 1)
		{
			for (int i = 0; i < 4; ++i)
			{
				TerrainQuadTree::Node *child = node.getSubNode(i);
				if (child)
				{
					IGNORE_RETURN (child->removeSubNodes(true));
				}
			}
		}
	}

	//-------------------------------------------------------------------

	bool s_installed = false;

	// 0: choose every tile again each time. 1: not when nothing it depends on has changed. 2: nor in subtrees where nothing has.
	int s_keepSelection = 2;

	//-------------------------------------------------------------------
	// Prioritize nearby and visible terrain before the outer rings.
	enum RequestOrder
	{
		RO_rest,
		RO_inView,
		RO_near,         // where everything the player touches or aims at stands
		RO_close,        // under the plants and the objects around the player
		RO_original,     // the original client at its default settings would show this tile, as far out as we look
		RO_COUNT
	};

	float const cs_originalFullDetail = 4.5f; // in chunks, defaults of the original client
	float const cs_originalThreshold  = 4.f;
	float const cs_closeRadius        = 200.f;
	float const cs_nearRadius         = 608.f;

	//-- A tile is only split when its neighbours are, so the coarser tiles just outside belong to a radius too.
	float const cs_radiusMargin       = 1.5f; // of the tile's own size

	//-- wider than the square of the largest build radius (8192 m)
	int const cs_requestOrderStep     = 1 << 27;

	bool orderRequests ()
	{
		static bool const order = ConfigFile::getKeyBool ("ClientTerrain", "orderGroundRequests", true);
		return order;
	}

	//-------------------------------------------------------------------
	// Time per frame for taking finished tiles into the world while playing. 0: no limit.
	float getInsertSeconds ()
	{
		static float const seconds = std::max (0.f, ConfigFile::getKeyFloat ("ClientTerrain", "groundInsertMilliseconds", 1.f)) * 0.001f;
		return seconds;
	}

	//-------------------------------------------------------------------

	bool haveSameParent (ClientProceduralTerrainAppearance::ChunkRequestInfo const & a, ClientProceduralTerrainAppearance::ChunkRequestInfo const & b)
	{
		int const mask = ~(a.m_size * 2 - 1);
		return a.m_size == b.m_size && (a.m_x & mask) == (b.m_x & mask) && (a.m_z & mask) == (b.m_z & mask);
	}
}

using namespace ClientProceduralTerrainAppearanceNamespace;

//----------------------------------------------------------------------

bool      ClientProceduralTerrainAppearance::LevelOfDetail::ms_useHeightBias;
float     ClientProceduralTerrainAppearance::LevelOfDetail::ms_forceHighThreshold;
float     ClientProceduralTerrainAppearance::LevelOfDetail::ms_threshold;
float     ClientProceduralTerrainAppearance::LevelOfDetail::ms_heightBiasFactor;
int       ClientProceduralTerrainAppearance::LevelOfDetail::ms_heightBiasMax;

// ======================================================================

// The options have to be known before the first save. The client saves them when a character is chosen,
// before the first planet makes a LevelOfDetail, and a save writes only the options it knows.

void ClientProceduralTerrainAppearance::LevelOfDetail::install ()
{
	if (s_installed)
		return;

	ms_useHeightBias     = !ConfigClientTerrain::getHeightBiasDisabled ();
	ms_threshold          = ConfigClientTerrain::getThreshold ();
	ms_heightBiasMax      = ConfigClientTerrain::getHeightBiasMax ();
	ms_heightBiasFactor   = ConfigClientTerrain::getHeightBiasFactor ();
	ms_forceHighThreshold = ConfigClientTerrain::getHighLevelOfDetailThreshold ();

	const char * const section = "ClientProceduralTerrainAppearance_LevelOfDetail";
	LocalMachineOptionManager::registerOption (ms_useHeightBias,       section, "useHeightBias");
	LocalMachineOptionManager::registerOption (ms_forceHighThreshold,  section, "forceHighThreshold");
	LocalMachineOptionManager::registerOption (ms_threshold,           section, "threshold");
	LocalMachineOptionManager::registerOption (ms_heightBiasFactor,    section, "heightBiasFactor");
	LocalMachineOptionManager::registerOption (ms_heightBiasMax,       section, "heightBiasMax");
	s_keepSelection      = ConfigFile::getKeyInt ("ClientTerrain", "keepTerrainSelection", 2);
	SwgLive::at("keepTerrainSelection", s_keepSelection);

	s_installed = true;
}

//-------------------------------------------------------------------

ClientProceduralTerrainAppearance::LevelOfDetail::LevelOfDetail (ClientProceduralTerrainAppearance& cpta) :
	m_cpta (cpta),
	m_chunkRequestInfoList (new ChunkRequestInfoList),
	m_referenceObject (0),
	m_frustum (0),
	m_dirty (true),
	m_buildRadiusSquared (0.f),
	m_thresholdInternal (0.0f),
	m_heightBiasThresholdInternal (0),
	m_forceHighRange (0.0f),
	m_forceHighRangeSquared (0.0f),
	m_lastNode (0),
	m_lastChangeCount (0),
	m_lastPosition (),
	m_lastBuildRadiusSquared (0.f),
	m_lastUseDistance2d (false),
	m_lastComplete (false),
	m_requestGroups (),
	m_urgentRequests (-1),
	m_blocksNode (0),
	m_blockOrigin (0),
	m_largestBlock (0),
	m_buildRadius (0.f),
	m_selection (1),
	m_previousChangeCount (0),
	m_mayKeepBlocks (false)
{
	install ();
	
	//-- set these to reset the internal precalculations
	setThreshold          (ms_threshold);
	setHeightBiasMax      (ms_heightBiasMax);
	setHeightBiasFactor   (ms_heightBiasFactor);
	setForceHighThreshold (ms_forceHighThreshold);
}

//-------------------------------------------------------------------

ClientProceduralTerrainAppearance::LevelOfDetail::~LevelOfDetail ()
{
	delete m_chunkRequestInfoList;
	m_chunkRequestInfoList = 0;
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::removeAllObjectsFromWorld (TerrainQuadTree::Node* const node) const
{
	TerrainQuadTree::Iterator clean_node_iter (node);
	TerrainQuadTree::Node* childNode = 0;

	//-- iterate through the quadtree
	while ((childNode = clean_node_iter.getCurNode ()) != 0)
	{
		if (childNode->getChunk ())
			safe_cast<ClientProceduralTerrainAppearance::ClientChunk*> (childNode->getChunk ())->removeObjectFromWorld ();

		IGNORE_RETURN (clean_node_iter.descend ());
	}
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setThreshold (const float threshold)
{
	ms_threshold = threshold;
	m_thresholdInternal = 1 / (ms_threshold * m_cpta.getChunkWidthInMeters ());

	setDirty (true);
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setHeightBiasMax (const int heightBiasMax)
{
	ms_heightBiasMax = heightBiasMax;
	setDirty (true);
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setHeightBiasFactor (const float heightBiasFactor)
{
	ms_heightBiasFactor = heightBiasFactor;
	m_heightBiasThresholdInternal = static_cast<int>(ms_heightBiasFactor * m_cpta.getChunkWidthInMeters ());
	setDirty (true);
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setForceHighThreshold (const float forceHighThreshold)
{
	ms_forceHighThreshold = forceHighThreshold;

	// the literal float const added to this is a a hack to prevent artifacts in tools like the
	// viewer where you can rotate around a chunk corner at a precise distance.
	
	m_forceHighRange = (ms_forceHighThreshold * m_cpta.getChunkWidthInMeters ()) + 0.012345f;
	m_forceHighRangeSquared = sqr (m_forceHighRange);

	setDirty (true);
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setUseHeightBias (const bool useHeightBias)
{
	ms_useHeightBias = useHeightBias;
	setDirty (true);
}

//-----------------------------------------------------------------

const ClientProceduralTerrainAppearance::ChunkRequestInfoList& ClientProceduralTerrainAppearance::LevelOfDetail::getChunkRequestInfoList () const
{
	return *m_chunkRequestInfoList;
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setDirty (const bool dirty)
{
	m_dirty = dirty;
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::isDirty () const
{
	return m_dirty;
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::getUseHeightBias () const
{
	return ms_useHeightBias;
}

//-----------------------------------------------------------------

float ClientProceduralTerrainAppearance::LevelOfDetail::getThreshold ()
{
	return ms_threshold;
}

//-----------------------------------------------------------------

int ClientProceduralTerrainAppearance::LevelOfDetail::getHeightBiasMax () const
{
	return ms_heightBiasMax;
}

//-----------------------------------------------------------------

float ClientProceduralTerrainAppearance::LevelOfDetail::getHeightBiasFactor () const
{
	return ms_heightBiasFactor;
}

//-----------------------------------------------------------------

float ClientProceduralTerrainAppearance::LevelOfDetail::getForceHighThreshold ()
{
	return ms_forceHighThreshold;
}

//-------------------------------------------------------------------

float ClientProceduralTerrainAppearance::LevelOfDetail::adjustFarDetail (float lod) const
{
	// Keep full-resolution tiles and their immediate neighbours unchanged.
	// Delay the 8-to-16 and coarser size transitions by at most eight
	// threshold steps. Keep this monotonic for quadtree neighbour stitching.
	static int const farDetail = clamp (0, ConfigFile::getKeyInt ("ClientTerrain", "farTerrainDetailPercent", 0), 50);
	if (farDetail && lod > 8.f)
		lod -= std::min (8.f, (lod - 8.f) * (static_cast<float>(farDetail) * 0.01f));
	return lod;
}

//-------------------------------------------------------------------
// The distance below which a node of this size is split.

float ClientProceduralTerrainAppearance::LevelOfDetail::getSplitDistance (int const size)
{
	int index = 0;
	while ((1 << index) < size)
		++index;

	if (m_splitDistance [index] < 0.f)
	{
		float low = 0.f;
		float high = 65536.f;
		for (int i = 0; i < 40; ++i)
		{
			float const middle = (low + high) * 0.5f;
			if (static_cast<int>(adjustFarDetail (middle * m_thresholdInternal)) + 1 < size)
				low = middle;
			else
				high = middle;
		}
		m_splitDistance [index] = m_forceHighRange + low;
	}
	return m_splitDistance [index];
}

//-------------------------------------------------------------------

int ClientProceduralTerrainAppearance::LevelOfDetail::computeDesiredLevelOfDetail (TerrainQuadTree::Node & snode, float & closeness)
{
	const float distanceSquaredToNode = snode.getDistanceSquared (m_referenceObject->getPosition_w ());
	
	if (m_mayKeepBlocks && snode.getSize () < (cs_smallestBlock << m_largestBlock))
	{
		// How near this distance is to where the split or the build range decision changes, less room for rounding.
		float const distance = sqrt (distanceSquaredToNode);
		float const slack = std::min (static_cast<float>(fabs (distance - getSplitDistance (snode.getSize ()))), static_cast<float>(fabs (distance - m_buildRadius))) - 0.05f;
		for (int i = m_largestBlock; i >= 0 && (cs_smallestBlock << i) > snode.getSize (); --i)
		{
			Block * const block = getBlock (snode, i);
			block->m_slack = std::min (block->m_slack, slack);
		}
	}

	//-- get minimum distance to node (closest corner)
	closeness = m_buildRadiusSquared - distanceSquaredToNode;

	//-- see if this node is inside our build radius
	if (closeness < 0)
	{
		snode.setOutsideBuildRange (true);
		return snode.getSize ();
	}
	
	// if the distance is within the high level of detail range, then just treat the distance as zero
	// otherwise, treat the distance as relative to the high-detail range.
	const float dist = (distanceSquaredToNode <= m_forceHighRangeSquared) ? 0 : (sqrt (distanceSquaredToNode) - m_forceHighRange);
	
	int levelOfDetailBias = 0;
	
	// this bias factor should be determined on a per-map or per-region basis, not
	// be arbitrary
	
	if (ms_useHeightBias && m_heightBiasThresholdInternal && snode.isBoxExtentInitialized ())
	{					
		const int delta_y = static_cast <int> (snode.getBoxExtent().getMax ().y - snode.getBoxExtent ().getMin ().y);
		
		levelOfDetailBias = delta_y / m_heightBiasThresholdInternal;
		levelOfDetailBias = std::min (levelOfDetailBias, static_cast<int>(snode.getSize () * ms_heightBiasMax / 100));		
		levelOfDetailBias *= snode.getSize ();					
	}

	float const lod = adjustFarDetail (dist * m_thresholdInternal);

	int result = static_cast<int>(lod) + 1 - levelOfDetailBias;
	if (result<1)
	{
		result=1;
	}

	return result;
}

//-----------------------------------------------------------------
/**
 * Higher is sooner: first by kind, then the nearest first. For the four children of node together, because they
 * are only shown together.
 */
int ClientProceduralTerrainAppearance::LevelOfDetail::computeRequestPriority (const TerrainQuadTree::Node & node, bool const inFrustum) const
{
	float const distanceSquared = node.getDistanceSquared (m_referenceObject->getPosition_w ());
	float const distance = static_cast<float> (sqrt (distanceSquared));
	float const chunkWidth = m_cpta.getChunkWidthInMeters ();
	float const margin = cs_radiusMargin * static_cast<float> (node.getSize ()) * chunkWidth;

	RequestOrder order = inFrustum ? RO_inView : RO_rest;

	if (static_cast<int> (std::max (0.f, distance - cs_originalFullDetail * chunkWidth) / (cs_originalThreshold * chunkWidth)) + 1 < node.getSize ())
		order = RO_original;
	else if (distance <= cs_closeRadius + margin)
		order = RO_close;
	else if (distance <= cs_nearRadius + margin)
		order = RO_near;

	return order * cs_requestOrderStep + clamp (0, static_cast<int> (m_buildRadiusSquared - distanceSquared), cs_requestOrderStep - 1);
}

//-----------------------------------------------------------------

int ClientProceduralTerrainAppearance::LevelOfDetail::requestSubNodeChunks(const TerrainQuadTree::Node& node, const int priority)
{
	const int half = node.getSize () / 2;
	
	int count = 0;
	for (int i = 0; i < 4; ++i)
	{
		const TerrainQuadTree::Node *child = node.getSubNode(i);

		if (child == 0 || child->getChunk() == 0)
		{			
			const int x = (i == 2 || i == 1) ? node.getX () : node.getX () + half;
			const int z = (i == 2 || i == 3) ? node.getZ () : node.getZ () + half;
			
			const ChunkRequestInfo ri (x, z, half, Graphics::getFrameNumber () + priority);
			m_chunkRequestInfoList->push_back (ri);

			++count;
		}
	}

	return count;
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::attemptSplit (TerrainQuadTree::Node * node)
{
	//-- hit the bottom of the tree, only one thing to do!
	if (node->getSize () == 1)
	{
		selectChunkForRender(node);
		// No children to worry about.
		return true;
	}

	float closeness = 0.f;

	//-- Get desired level of detail for this node.
	//-- Detail level is a measure of the node's desired
	//-- size in chunk-space.
	const int desiredSize = computeDesiredLevelOfDetail (*node, closeness);

	//-- if the node was marked as outstide the build range
	//-- free up its sub-tree, starting with grandchildren.
	if (node->isOutsideBuildRange ())
	{
		cleanupSubNodeChunks(*node);
		deselectChunkForRender(node);
		deselectChildChunksForRender(node); // make sure there are no children selected for render
		return true;
	}

	//-- if the desired size of this node is less than the actual
	//-- size, then split it.
	if (desiredSize < node->getSize())
	{
		const int requests = requestSubNodeChunks(*node, 0); // refreshRequestPriorities sets the priority
		const bool wasFilled = 0 == requests;
		
		if (requests)
		{
			RequestGroup const group = { node, closeness, requests };
			m_requestGroups.push_back (group);
			if (m_mayKeepBlocks)
				for (int i = m_largestBlock; i >= 0 && (cs_smallestBlock << i) >= node->getSize (); --i)
					getBlock (*node, i)->m_complete = false;
		}

		if (wasFilled)
		{
			// This is the only non-terminal exit case.
			// A successful split.
			deselectChunkForRender(node);
			return true;
		}
		else
		{
			selectChunkForRender(node);
			deselectChildChunksForRender(node); // make sure there are no children selected for render
			//-- this indicates that we had to stop splitting nodes prematurely, thus the perfect level of detail fill is incomplete
			return false;
		}
	}
	else //-- desired size of this node is GE than the actual size.
	{
		//-- free up node's sub-tree, starting with grandchildren.
		cleanupSubNodeChunks(*node);
		NOT_NULL (node->getChunk());
		selectChunkForRender(node);
		deselectChildChunksForRender(node); // make sure there are no children selected for render

		return true;
	}
} 

//-----------------------------------------------------------------

struct Wombat
{
	int outer [2]; // neighbors outside the parent quad
};

static const Wombat s_wombats[4] =
{
	{
		{TerrainQuadTree::Node::NORTH,TerrainQuadTree::Node::EAST}
	},
	{
		{TerrainQuadTree::Node::NORTH,TerrainQuadTree::Node::WEST}
	},
	{
		{TerrainQuadTree::Node::SOUTH,TerrainQuadTree::Node::WEST}
	},
	{
		{TerrainQuadTree::Node::SOUTH,TerrainQuadTree::Node::EAST}
	}
};

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::processSplitList()
{
	
	bool complete = true;

	//-- attempt splits on all nodes.
	{
		for (SplitList::iterator iter = m_currentSplitList.begin(); iter != m_currentSplitList.end(); ++iter)
		{
			complete = attemptSplit (*iter) && complete;
		}
	}
	
	int const blockLevel = m_mayKeepBlocks && !m_currentSplitList.empty () ? getBlockLevel (m_currentSplitList.front ()->getSize ()) : -1;
	int const childBlockLevel = m_mayKeepBlocks && !m_currentSplitList.empty () ? getBlockLevel (m_currentSplitList.front ()->getSize () / 2) : -1;
	if (blockLevel >= 0)
	{
		for (SplitList::const_iterator iter = m_currentSplitList.begin (); iter != m_currentSplitList.end (); ++iter)
			setBlockState (**iter, (*iter)->isOutsideBuildRange () ? BS_outside : (*iter)->isSelectedForRender () ? BS_selected : BS_split);
		if (blockLevel == m_largestBlock)
			collectLargestBlocks ();
		chooseKeptBlocks (blockLevel);
	}
	
	{
		for (SplitList::iterator iter = m_currentSplitList.begin (); iter != m_currentSplitList.end (); ++iter)
		{
			
			TerrainQuadTree::Node * node = (*iter);
			
			NOT_NULL (node);
			
			if (blockLevel >= 0 && getBlock (*node, blockLevel)->m_kept == m_selection)
				continue;

			if (node->isOutsideBuildRange())
			{
				continue;
			}

			// if a node is selected for render after 'attemptSplit' this means:
			//    a) The node is of size 1.
			// OR b) requestSubNodeChunks returned non-zero (requests still pending).
			// OR c) the node was already high detail enough.
			//
			// if a node is NOT selected for render after 'attemptSplit' this means:
			//    a) The node was outside the build range. (case handled above).
			//    b) The node was split and no requests are pending (complete children).

			if (!node->isSelectedForRender()) // If the node was split and no requests are pending (complete children).
			{
			#ifdef _DEBUG
				ClientChunk *_chunk = safe_cast<ClientChunk*>(node->getChunk());
				DEBUG_FATAL(_chunk && _chunk->isObjectInWorld(), ("chunk should not be in world."));
			#endif

				bool larger [4] = { false, false, false, false };
				int i;
				
				//-- check the edges for larger neighbors
				for (i = 0; i < 4; ++i)
				{
					const TerrainQuadTree::Node * const neighbor = node->getNeighbor (i);

					if (neighbor && neighbor->isSelectedForRender())
					{
						larger[i] = true;
					}
				}

				//-- handle the corners
				for (i = 0; i < 4; ++i)
				{
					const Wombat & wb = s_wombats [i];

					TerrainQuadTree::Node * const snode = node->getSubNode (i);

					//-- cannot descend
					if (larger [wb.outer [0]] || larger [wb.outer [1]])
					{
						snode->setHasLargerNeighbor (wb.outer [0], larger [wb.outer [0]]);
						snode->setHasLargerNeighbor (wb.outer [1], larger [wb.outer [1]]);
						
						// if our chunks larger-neighbor flags don't match the node's larger-neighbor flags
						// reset the chunk's flags.
						NOT_NULL (snode->getChunk ());
						if (snode->getHasLargerNeighbor(0) != snode->getChunk()->getHasLargerNeighbor(0) ||
							 snode->getHasLargerNeighbor(1) != snode->getChunk()->getHasLargerNeighbor(1) ||
							 snode->getHasLargerNeighbor(2) != snode->getChunk()->getHasLargerNeighbor(2) ||
							 snode->getHasLargerNeighbor(3) != snode->getChunk()->getHasLargerNeighbor(3)
							 )
						{
							safe_cast <ClientChunk *>(snode->getChunk ())->resetIndices (snode->getHasLargerNeighbors());
							noteShownArea(safe_cast <ClientChunk *>(snode->getChunk ())); // its edge triangles moved
						}

						selectChunkForRender(snode);
						if (childBlockLevel >= 0)
							setBlockState (*snode, BS_selected);

						// make sure there are no children selected for render
						// Not sure if this is needed....
						deselectChildChunksForRender(snode); 
					}
					else //-- can descend
					{
						m_nextSplitList.push_back (snode);						
					}
				}
			}
			else // is selected for render
			{		
				//-----------------------------------------------------------------
				//-- fixup cracks in unsplit nodes
				//-----------------------------------------------------------------

				const TerrainQuadTree::Node * const p = node->getParent ();

				if (p)
				{
					//-- check the edges for larger neighbors
					for (int i = 0; i < 2; ++i)
					{
						const int outer = s_wombats [node->getChildIndex ()].outer [i];
						const TerrainQuadTree::Node * const neighbor = p->getNeighbor (outer);

						if (neighbor && neighbor->isSelectedForRender ())
						{
							node->setHasLargerNeighbor (outer, true);
						}
					}
				}
				
				// if our chunks larger-neighbor flags don't match the node's larger-neighbor flags
				// reset the chunk's flags.
				NOT_NULL (node->getChunk ());
				if (node->getHasLargerNeighbor(0) != node->getChunk()->getHasLargerNeighbor(0) ||
					 node->getHasLargerNeighbor(1) != node->getChunk()->getHasLargerNeighbor(1) ||
					 node->getHasLargerNeighbor(2) != node->getChunk()->getHasLargerNeighbor(2) ||
					 node->getHasLargerNeighbor(3) != node->getChunk()->getHasLargerNeighbor(3)
					 )
				{
					safe_cast <ClientChunk *>(node->getChunk ())->resetIndices (node->getHasLargerNeighbors());
					noteShownArea(safe_cast <ClientChunk *>(node->getChunk ())); // its edge triangles moved
				}
				
			}
		}
	}
	
	m_currentSplitList.clear ();
	m_currentSplitList.swap(m_nextSplitList);
	return complete;
}


//-----------------------------------------------------------------
// Which tiles a block (a node of one of the block sizes) shows depends on its own nodes' decisions and on the tiles
// touching it. Those tiles belong to the eight blocks around it, and their own choice comes from there or from coarser
// levels, which show in the nine blocks' states. So when all nine have the state they had, no node in them can have
// crossed one of its distances and none gained or lost a chunk, the block's tiles, edges and world objects are what
// they already are.

int ClientProceduralTerrainAppearance::LevelOfDetail::getBlockLevel (int const size) const
{
	for (int i = 0; i <= m_largestBlock; ++i)
		if (size == cs_smallestBlock << i)
			return i;
	return -1;
}

//-----------------------------------------------------------------

ClientProceduralTerrainAppearance::LevelOfDetail::Block * ClientProceduralTerrainAppearance::LevelOfDetail::getBlock (const TerrainQuadTree::Node & node, int const blockLevel)
{
	int const size = cs_smallestBlock << blockLevel;
	return &m_blocks [blockLevel][static_cast<size_t>(((node.getZ () - m_blockOrigin) / size) * m_blocksPerSide [blockLevel] + (node.getX () - m_blockOrigin) / size)];
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::setBlockState (const TerrainQuadTree::Node & node, BlockState const state)
{
	Block * const block = getBlock (node, getBlockLevel (node.getSize ()));
	block->m_lastState = static_cast<uint8>(block->m_selection + 1 == m_selection ? block->m_state : BS_none);
	block->m_state = static_cast<uint8>(state);
	block->m_selection = m_selection;
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::isBlockUnchanged (const TerrainQuadTree::Node * const node, int const blockLevel)
{
	if (!node)
		return false;

	for (int i = blockLevel + 1; i <= m_largestBlock; ++i)
		if (getBlock (*node, i)->m_kept == m_selection)
			return true;

	Block const & block = *getBlock (*node, blockLevel);
	if (block.m_selection != m_selection)
		return block.m_selection + 1 != m_selection; // not reached now: was it before?

	if (block.m_state != block.m_lastState)
		return false;

	return block.m_state != BS_split || (node->getChangeCount () <= m_previousChangeCount && block.m_slack > 0.f && m_lastPosition.magnitudeBetweenSquared (block.m_position) < sqr (block.m_slack));
}

//-----------------------------------------------------------------
// The tiles above the largest blocks have decided by now, and one that is shown whole again has deleted the nodes below
// its children, blocks among them. So the blocks are listed from what the tree still holds. The smaller ones are listed
// after their parents have decided and need no such care.

void ClientProceduralTerrainAppearance::LevelOfDetail::collectLargestBlocks ()
{
	BlockPointerList & blocks = m_currentBlocks [m_largestBlock];
	blocks.clear ();
	TerrainQuadTree::Node * node = 0;
	TerrainQuadTree::Iterator iter (m_blocksNode);
	while ((node = iter.getCurNode ()) != 0)
	{
		if (node->getSize () == cs_smallestBlock << m_largestBlock)
		{
			Block * const block = getBlock (*node, m_largestBlock);
			block->m_node = node;
			blocks.push_back (block);
			IGNORE_RETURN (iter.advance ());
		}
		else
			IGNORE_RETURN (iter.descend ());
	}
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::LevelOfDetail::chooseKeptBlocks (int const blockLevel)
{
	BlockPointerList const & blocks = m_currentBlocks [blockLevel];
	for (BlockPointerList::const_iterator i = blocks.begin (); i != blocks.end (); ++i)
	{
		Block & block = **i;
		TerrainQuadTree::Node const * const node = block.m_node;
		if (block.m_selection != m_selection || block.m_state != BS_split || !block.m_complete || !isBlockUnchanged (node, blockLevel))
			continue;

		TerrainQuadTree::Node const * const north = node->getNeighbor (TerrainQuadTree::Node::NORTH);
		TerrainQuadTree::Node const * const south = node->getNeighbor (TerrainQuadTree::Node::SOUTH);
		if (north && south &&
			isBlockUnchanged (north, blockLevel) && isBlockUnchanged (south, blockLevel) &&
			isBlockUnchanged (node->getNeighbor (TerrainQuadTree::Node::WEST), blockLevel) && isBlockUnchanged (node->getNeighbor (TerrainQuadTree::Node::EAST), blockLevel) &&
			isBlockUnchanged (north->getNeighbor (TerrainQuadTree::Node::WEST), blockLevel) && isBlockUnchanged (north->getNeighbor (TerrainQuadTree::Node::EAST), blockLevel) &&
			isBlockUnchanged (south->getNeighbor (TerrainQuadTree::Node::WEST), blockLevel) && isBlockUnchanged (south->getNeighbor (TerrainQuadTree::Node::EAST), blockLevel))
		{
			block.m_kept = m_selection;
			// The larger blocks around it are being looked into: they can move no further than this one can.
			float const slack = block.m_slack - sqrt (m_lastPosition.magnitudeBetweenSquared (block.m_position)) - 0.01f;
			for (int j = blockLevel + 1; j <= m_largestBlock; ++j)
			{
				Block * const larger = getBlock (*node, j);
				larger->m_slack = std::min (larger->m_slack, slack);
			}
		}
	}

	for (BlockPointerList::const_iterator i = blocks.begin (); i != blocks.end (); ++i)
	{
		Block & block = **i;
		if (block.m_kept == m_selection)
			continue;

		// While a block is kept, the smaller ones in it are not looked at: bring those it had up to date.
		int const lastState = block.m_selection == m_selection ? block.m_lastState : block.m_selection + 1 == m_selection ? block.m_state : BS_none;
		if (blockLevel > 0 && lastState == BS_split && block.m_opened + 1 != m_selection)
		{
			for (int j = 0; j < 4; ++j)
				if (block.m_node->getSubNode (j))
				{
					Block * const smaller = getBlock (*block.m_node->getSubNode (j), blockLevel - 1);
					if (smaller->m_selection == block.m_opened)
						smaller->m_selection = m_selection - 1;
				}
		}

		block.m_opened = m_selection;
		block.m_position = m_lastPosition;
		block.m_slack = 1.e9f;
		block.m_complete = block.m_state != BS_selected;
		for (int j = 0; j < 4; ++j)
			if (block.m_node->getSubNode (j))
				prepareNodes (block.m_node->getSubNode (j), blockLevel - 1);
	}
}

//-----------------------------------------------------------------
// Clears the last selection's flags down to the blocks of this level, which chooseKeptBlocks takes care of.

void ClientProceduralTerrainAppearance::LevelOfDetail::prepareNodes (TerrainQuadTree::Node * const node, int const blockLevel)
{
	TerrainQuadTree::Node *snode = 0;
	TerrainQuadTree::Iterator clean_node_iter (node);
	while ((snode = clean_node_iter.getCurNode()) != 0)
	{
		snode->setOutsideBuildRange(false);
		snode->setSelectedForRender(false);
		snode->clearHasLargerNeighbors();

		if (blockLevel >= 0 && snode->getSize () == cs_smallestBlock << blockLevel)
		{
			Block * const block = getBlock (*snode, blockLevel);
			block->m_node = snode;
			m_currentBlocks [blockLevel].push_back (block);
			IGNORE_RETURN(clean_node_iter.advance());
		}
		else
			IGNORE_RETURN(clean_node_iter.descend());
	}
}

//-----------------------------------------------------------------
// The selection follows from the settings (setDirty), the tree, the build radius and where the reference object is.
// The camera only sets the order in which missing chunks are built.

bool ClientProceduralTerrainAppearance::LevelOfDetail::isLastSelectionCurrent (const Vector & position, float const buildRadiusSquared, const TerrainQuadTree::Node * const node) const
{
	return s_keepSelection && !m_dirty && node == m_lastNode && TerrainQuadTree::getChangeCount () == m_lastChangeCount && buildRadiusSquared == m_lastBuildRadiusSquared && position == m_lastPosition;
}

//-----------------------------------------------------------------
// Gives the last selection's requests the priorities a new selection would, for this frame and view.

void ClientProceduralTerrainAppearance::LevelOfDetail::refreshRequestPriorities ()
{
	m_urgentRequests = 0;

	ChunkRequestInfoList::iterator request = m_chunkRequestInfoList->begin ();
	for (RequestGroupList::const_iterator i = m_requestGroups.begin (); i != m_requestGroups.end (); ++i)
	{
		float closeness = i->m_closeness;
		bool const inFrustum = !i->m_node->isBoxExtentInitialized () || m_frustum->intersects (i->m_node->getBoxExtent ().getSphere ());
		if (inFrustum)
			closeness *= 2;

		int const priority = orderRequests () ? computeRequestPriority (*i->m_node, inFrustum) : Graphics::getFrameNumber () + static_cast<int>(closeness);
		for (int j = 0; j < i->m_count; ++j, ++request)
			request->m_priority = priority;

		if (priority >= RO_close * cs_requestOrderStep)
			m_urgentRequests += i->m_count;
	}
}

//-----------------------------------------------------------------
/**
 * True when the ground is final where plants and nearby objects stand, and everywhere at least what the original client
 * shows at its default settings. The rest comes while playing.
 */
bool ClientProceduralTerrainAppearance::LevelOfDetail::isGoodEnoughToPlay () const
{
	return orderRequests () && m_urgentRequests == 0;
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::LevelOfDetail::selectActualLevelOfDetail(const Camera* const camera,
																											const Object* const referenceObject, 
																											const Volume* const frustum, 
																											TerrainQuadTree::Node* const node
																											)
{
	m_referenceObject = referenceObject;
	m_frustum = frustum;

	// Preserve legacy camera coverage by default. The optional radius is a
	// radial distance in metres, independent of the near detail thresholds.
	static int const farRadius = clamp (0, ConfigFile::getKeyInt ("ClientTerrain", "farTerrainRadius", 0), 8192);
	float const legacyRadius = 4096.f * ms_sqrt_2;
	float const requested = camera ? std::min (camera->getFarPlane (), static_cast<float>(farRadius)) : 0.f;
	m_buildRadiusSquared = sqr (std::max (legacyRadius, requested));

	Vector const position = referenceObject->getPosition_w ();
	if (isLastSelectionCurrent (position, m_buildRadiusSquared, node))
	{
		refreshRequestPriorities ();
		m_referenceObject = 0;
		m_frustum = 0;
		return m_lastComplete;
	}

	// What the last selection decided holds for this one only under the same rules.
	bool const sameRules = !m_dirty && node == m_lastNode && m_buildRadiusSquared == m_lastBuildRadiusSquared && TerrainQuadTree::getUseDistance2d () == m_lastUseDistance2d;
	m_buildRadius = sqrt (m_buildRadiusSquared);
	m_mayKeepBlocks = s_keepSelection > 1 && node->getSize () > cs_smallestBlock && !(ms_useHeightBias && m_heightBiasThresholdInternal);
	++m_selection;
	if (!sameRules || !m_mayKeepBlocks)
	{
		m_selection += 2; // no block remembers the selection before this one
		std::fill (m_splitDistance, m_splitDistance + 16, -1.f);
	}
	if (m_mayKeepBlocks && node != m_blocksNode) // m_lastNode also changes while no blocks are kept
	{
		m_blocksNode = node;
		Block const empty = { 0, Vector (), 0.f, 0, 0, 0, BS_none, BS_none, false };
		m_blockOrigin = node->getX ();
		m_largestBlock = 0;
		while (m_largestBlock + 1 < cs_blockLevels && (cs_smallestBlock << (m_largestBlock + 1)) < node->getSize ())
			++m_largestBlock;
		for (int i = 0; i <= m_largestBlock; ++i)
		{
			m_blocksPerSide [i] = node->getSize () / (cs_smallestBlock << i);
			m_blocks [i].assign (static_cast<size_t>(m_blocksPerSide [i]) * static_cast<size_t>(m_blocksPerSide [i]), empty);
		}
	}
	m_previousChangeCount = m_lastChangeCount;

	// Taken before the selection, which can drop chunks itself: then the next call selects again, as it always did.
	m_lastNode = node;
	m_lastChangeCount = TerrainQuadTree::getChangeCount ();
	m_lastPosition = position;
	m_lastBuildRadiusSquared = m_buildRadiusSquared;
	m_lastUseDistance2d = TerrainQuadTree::getUseDistance2d ();
	m_requestGroups.clear ();

	//--------------------------------------------------------------------------
	//-- prepare each node for LOD calculation by clearing relevant flags.
	for (int i = 0; i < cs_blockLevels; ++i)
		m_currentBlocks [i].clear ();
	prepareNodes (node, m_mayKeepBlocks ? m_largestBlock : -1);
	//--------------------------------------------------------------------------

	m_chunkRequestInfoList->clear ();

	bool complete = true;
	m_nextSplitList.clear();
	m_currentSplitList.clear();
	m_currentSplitList.push_back(node);
	while (!m_currentSplitList.empty())
	{
		complete = processSplitList() && complete;
	}
	refreshRequestPriorities ();
	//--------------------------------------------------------------------------

#ifdef _DEBUG
	//--------------------------------------------------------------------------
	//-- iterate through the quadtree and remove all the chunks from the world.
	//-- also, prepare each node for LOD calculation by clearing relevant flags.
	{
		TerrainQuadTree::Node *snode = 0;
		TerrainQuadTree::Iterator test_node_iter (node);
		while ((snode = test_node_iter.getCurNode()) != 0)
		{
			ClientChunk *chunk = safe_cast<ClientChunk*>(snode->getChunk());
			if (snode->isSelectedForRender())
			{
				DEBUG_FATAL(!chunk->isObjectInWorld(), ("Chunk is selected for render but not in the world!"));
			}
			else
			{
				if (chunk)
				{
					DEBUG_FATAL(chunk->isObjectInWorld(), ("Chunk is not selected for render but is in the world!"));
				}
			}
			IGNORE_RETURN(test_node_iter.descend());
		}
	}
	//--------------------------------------------------------------------------
#endif

	m_referenceObject = 0;
	m_frustum = 0;

	setDirty (false);
	m_lastComplete = complete;

	return complete;
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::initializeLevelOfDetail (const int levels)
{
	DEBUG_FATAL (levels > 5, ("terrain initializeLevelOfDetail levels %d is too deep.\n", levels));

	TerrainQuadTree::Node * snode = 0;
	TerrainQuadTree::Iterator node_iter (getChunkTree ()->getTopNode ());

	const int create_extra_chunk_threshold = getChunkTree ()->getTopNode ()->getSize () / (1 << (levels-1));

	//-- iterate through the quadtree
	while ((snode = node_iter.getCurNode ()) != 0)
	{
		// a chunkless node subtree is worthless for testing distances and/or frustum intersection
		// so the first thing we need to have is some chunks
		
		if (snode->getChunk () == 0 && snode->getSize () >= create_extra_chunk_threshold)
		{
			createChunk (snode->getX (), snode->getZ (), snode->getSize (), snode->getHasLargerNeighbors ());
			
			// place new subnodes if needed
			if (snode->getSize () > 1)
			{
				const int half = snode->getSize () / 2;
				for (int i = 0; i < 4; ++i )
				{
					if (snode->getSubNode (i) == 0)
					{
						snode->addNode ( new TerrainQuadTree::Node(
							(i == 2 || i == 1) ? snode->getX () : snode->getX () + half,
							(i == 2 || i == 3) ? snode->getZ () : snode->getZ () + half,
							half,
							proceduralTerrainAppearanceTemplate->getChunkWidthInMeters ()), i);
					}
				}
			}
			IGNORE_RETURN (node_iter.descend ());
			continue;
		}
		
		IGNORE_RETURN (node_iter.advance ());
		continue;
	}
}

//-----------------------------------------------------------------

bool ClientProceduralTerrainAppearance::selectActualLevelOfDetail (const Camera* camera, const Object* const referenceObject, const Volume* const frustum)
{
	NOT_NULL (referenceObject);
	NOT_NULL (frustum);

	NOT_NULL (getChunkTree ()->getTopNode ());

	TerrainQuadTree::Node * startNode = getChunkTree ()->getTopNode ();
	startNode->clearHasLargerNeighbors ();

	//-- the level of detail generator must have at least the root chunk to function
	if (startNode->getChunk () == 0)
	{		

		DEBUG_FATAL (startNode->getNumberOfChunks (), ("terrain level of detail root node is chunkless but children have chunks.\n"));
		initializeLevelOfDetail (1);
		DEBUG_REPORT_LOG_PRINT (ConfigSharedTerrain::getDebugReportLogPrint (),(" INIT chunk count %d\n", getChunkTree ()->getNumberOfChunks ()));		
	}

	std::vector<Rectangle2d> shownAreas;
	if (ClientRadialFloraManager::followsShownGround ())
		ms_shownAreas = &shownAreas;

	bool complete = m_levelOfDetail->selectActualLevelOfDetail (camera, referenceObject, frustum, startNode);

	ms_shownAreas = 0;
	if (!shownAreas.empty ())
	{
		for (FloraManagerList::const_iterator i = m_floraManagerList->begin (); i != m_floraManagerList->end (); ++i)
			(*i)->markGroundShown (shownAreas);
	}

#if _DEBUG

	TerrainQuadTree::Iterator node_iter (getChunkTree ()->getTopNode ());

	TerrainQuadTree::Node * snode = 0;
	
	//-- iterate through the quadtree
	while ((snode = node_iter.getCurNode ()) != 0)
	{
		if (snode->isSelectedForRender ())
		{
			const Wombat & wb = s_wombats [snode->getChildIndex ()];

			UNREF (wb);

			DEBUG_FATAL (!snode->getHasLargerNeighbor (wb.outer [0]) &&
				snode->getParent () &&
				snode->getParent ()->getNeighbor (wb.outer [0]) &&
				snode->getParent ()->getNeighbor (wb.outer [0])->isSelectedForRender (), ("crack in terrain\n"));

			DEBUG_FATAL (!snode->getHasLargerNeighbor (wb.outer [1]) &&
				snode->getParent () &&
				snode->getParent ()->getNeighbor (wb.outer [1]) &&
				snode->getParent ()->getNeighbor (wb.outer [1])->isSelectedForRender (), ("crack in terrain\n"));

			IGNORE_RETURN (node_iter.advance ());
			continue;
		}

		IGNORE_RETURN (node_iter.descend ());
	}

#endif

	const ChunkRequestInfoList& requestInfoList = m_levelOfDetail->getChunkRequestInfoList ();

	//-- todo remove this when the level of detail system proactively pre-requests chunks
	DEBUG_FATAL (complete && requestInfoList.size (), ("terrain level of detail claimed to be complete but requested more chunks.\n"));
	
	//-- in order, the list replaces what is waiting, so an empty one counts too
	if (!requestInfoList.empty () || (ms_multiThreadedTerrainGeneration && orderRequests ()))
	{
		if (ms_multiThreadedTerrainGeneration)
			insertChunkCreationRequests (requestInfoList);
		else
		{
			for (ChunkRequestInfoList::const_iterator iter = requestInfoList.begin (); iter != requestInfoList.end (); ++iter)
			{
				const ChunkRequestInfo& requestInfo = (*iter);
				createChunk (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size, 0);
			}
		}
	}

	return complete;
}

// ======================================================================

// Called with m_requestCriticalSection held.

void ClientProceduralTerrainAppearance::openRequestGates ()
{
	m_requestGate.open ();
	if (!m_helperList->empty ())
		m_helperGate.open ();
}

//-----------------------------------------------------------------
/**
 * Takes the most urgent request, for a helper the most urgent one that it can do. Called with m_requestCriticalSection held.
 * @return false if no request is available.
 */
bool ClientProceduralTerrainAppearance::claimChunkRequest (const bool isHelper, ChunkRequestInfo& requestInfo)
{
	ChunkRequestInfoMap::iterator iter = m_pendingChunkRequestInfoMap->end ();

	if (isHelper && (m_runTimeRuleEverywhere || !m_runTimeRuleExtentList->empty ()))
	{
		if (m_runTimeRuleEverywhere)
			return false;

		int tries = 64;
		for (;;)
		{
			if (iter == m_pendingChunkRequestInfoMap->begin () || !tries--)
				return false;

			--iter;

			//-- the same area as in TerrainGenerator::affect, which leaves out rules that do not touch it
			const ChunkRequestInfo& candidate = iter->second;
			const Vector start = getChunkStart (candidate.m_x, candidate.m_z, candidate.m_size);
			const float width = static_cast<float> (numberOfPoles - 1) * (proceduralTerrainAppearanceTemplate->getTileWidthInMeters () * 0.5f * candidate.m_size);
			const Rectangle2d extent (start.x, start.z, start.x + width, start.z + width);

			RegionList::const_iterator rule = m_runTimeRuleExtentList->begin ();
			while (rule != m_runTimeRuleExtentList->end () && !rule->intersects (extent))
				++rule;

			if (rule == m_runTimeRuleExtentList->end ())
				break;
		}
	}
	else
	{
		if (iter == m_pendingChunkRequestInfoMap->begin ())
			return false;

		--iter;
	}

	//-- make a copy
	requestInfo = iter->second;
	m_pendingChunkRequestInfoMap->erase (iter);

	DEBUG_FATAL (requestInfo.m_chunk, ("pending chunk request had non-null chunk\n"));

	//-- go ahead and insert the chunkless request on the completed set
	m_completedChunkRequestInfoList->push_back (requestInfo);

	return true;
}

//-----------------------------------------------------------------
/**
 * Fills in the chunk of a claimed request. Several can be under way, so it need not be the last one. Called with
 * m_requestCriticalSection held.
 */
void ClientProceduralTerrainAppearance::finishChunkRequest (const ChunkRequestInfo& requestInfo)
{
	for (size_t i = m_completedChunkRequestInfoList->size (); i-- > 0; )
	{
		const ChunkRequestInfo& claimed = (*m_completedChunkRequestInfoList) [i];
		if (!claimed.m_chunk && claimed == requestInfo)
		{
			claimed.m_chunk = requestInfo.m_chunk;
			return;
		}
	}

	DEBUG_FATAL (true, ("finished chunk was not requested\n"));
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::threadRoutine()
{
	for (;;)
	{
		// if the thread is terminated while we are waiting here, then the path of execution will be A
		m_requestGate.wait(); // C1 - fall through

		m_requestCriticalSection.enter (); // A1, C2: wait here until the destructor releases the lock
		for (;;)
		{
			if (m_quitRequestThread) // A2, B3, C3: true
			{
				m_requestCriticalSection.leave(); // A3, B4, C4
				return; // A4, B5, C5 terminate thread
			}

			ChunkRequestInfo requestInfo;
			if (!claimChunkRequest (false, requestInfo))
				break;

			if (getChunkTree ()->getTopNode ()->getChunk () == 0)
				WARNING(true, ("ClientProceduralTerrainAppearance_LevelOfDetail processing threadRoutine with no master chunk"));

			//-- the chunk was claimed after these changes, or is claimed again because of later ones
			takeRunTimeRuleChanges ();

			//-- we can desynchronize while we do the actual (expensive) work of creating the chunk
			m_requestCriticalSection.leave ();
			// Thread can't terminate until the critical section is released

#ifdef __EMSCRIPTEN__
			JobTrace::Scope const trace ("ground thread makes a piece", 0);
#endif
			applyRunTimeRuleChanges ();
			requestInfo.m_chunk = createClientChunk (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size, 0, m_requestGround);
			// If it terminates while we are creating the chunk, the flow of control will be B

			//-- resync to modify the completed chunk request info
			m_requestCriticalSection.enter (); // B1 - enters here when the destructor releases the lock

			finishChunkRequest (requestInfo); // B2 - useless
		}

		m_requestGate.close();
		m_requestCriticalSection.leave();
		// If the terminate request happens here before we wait on the gate, path C
	}
}

//-----------------------------------------------------------------
// As threadRoutine.

void ClientProceduralTerrainAppearance::helperRoutine (GroundHelper* const helper)
{
	for (;;)
	{
		m_helperGate.wait ();

		m_requestCriticalSection.enter ();
		for (;;)
		{
			if (m_quitRequestThread)
			{
				m_requestCriticalSection.leave ();
				return;
			}

			ChunkRequestInfo requestInfo;
			if (!claimChunkRequest (true, requestInfo))
				break;

			m_requestCriticalSection.leave ();
#ifdef __EMSCRIPTEN__
			JobTrace::Scope const trace ("ground helper makes a piece", 0);
#endif
			requestInfo.m_chunk = createClientChunk (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size, 0, helper);
			m_requestCriticalSection.enter ();

			finishChunkRequest (requestInfo);
		}

		//-- The next requests open it again. While the ground is incomplete those come every frame.
		m_helperGate.close ();
		m_requestCriticalSection.leave ();
	}
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::retrieveCompletedChunkCreationRequests ()
{
	if (!ms_multiThreadedTerrainGeneration)
		return;

	m_requestCriticalSection.enter ();
	{
		m_chunksGeneratedThisFrame = m_completedChunkRequestInfoList->size ();

		switch (m_requestThreadMode)
		{
		case RTM0_normal:
			{
				if (!m_completedChunkRequestInfoList->empty ())
				{
					BoxExtent boxExtent;
					boxExtent.setMin (Vector::maxXYZ);
					boxExtent.setMax (Vector::negativeMaxXYZ);

					//-- The rest waits for the next frame, in the order it was asked for. At least one group of four goes in.
					float const limit = m_insertAllChunks ? 0.f : getInsertSeconds ();
					PerformanceTimer timer;
					timer.start ();

					ChunkRequestInfoList::iterator iter = m_completedChunkRequestInfoList->begin ();
					ChunkRequestInfoList::iterator end = m_completedChunkRequestInfoList->end ();
					bool inserted = false;
					for (; iter != end; ++iter)
					{
						const ChunkRequestInfo& requestInfo = *iter;

						//-- a null chunk means that this request is actually still being created
						//-- all the remaining elements of the vector are being created.
						//-- stop here
						if (!requestInfo.m_chunk)
							break;

						if (limit > 0.f && iter != m_completedChunkRequestInfoList->begin () && !haveSameParent (*(iter - 1), requestInfo) && timer.getSplitTime () > limit)
							break;

						// add it to the terrain
						if (getChunkTree ()->findChunk (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size) == 0)
						{
							//-- Not in the thread that made it: that would read the owner while it is being deleted
							requestInfo.m_chunk->setOwner (getOwner ());
							IGNORE_RETURN (getChunkTree ()->addChunk (requestInfo.m_chunk, requestInfo.m_size));
							createFlora (requestInfo.m_chunk);

							//-- tell the flora system the chunk has changed
							boxExtent.grow (requestInfo.m_chunk->getBoxExtent ());
							inserted = true;
						}
						else
						{
							static int count = 0;
							DEBUG_REPORT_LOG_PRINT (ConfigSharedTerrain::getDebugReportLogPrint (), ("Deleted chunk immediately after creating it %d (%d,%d; %d)!\n", ++count, requestInfo.m_x, requestInfo.m_z, requestInfo.m_size));
							delete requestInfo.m_chunk;
							requestInfo.m_chunk = 0;
						}
					}

					IGNORE_RETURN (m_completedChunkRequestInfoList->erase (m_completedChunkRequestInfoList->begin (), iter));

					//-- Tell the flora system what regions have changed. With nothing taken in, the box is still inside out, and
					//   its owners would take that for the whole world and place every plant again.
					if (inserted)
					{
						//-- unless the plants follow the drawn tiles: these are not drawn yet
						if (!ClientRadialFloraManager::followsShownGround ())
							std::for_each (m_floraManagerList->begin (), m_floraManagerList->end (), VoidBindSecond (VoidMemberFunction (&ClientRadialFloraManager::markExtentDirty), &boxExtent));

						TerrainObject::terrainChanged (Rectangle2d (boxExtent.getLeft (), boxExtent.getBack (), boxExtent.getRight (), boxExtent.getFront ()));
					}
				}
			}
			break;

		case RTM1_clearingRequests:
			{
				//-- Unfortunately, if we're clearing requests, we need 
				//   throw away chunks we've potentially generated. We 
				//   can't just clear the completed request list because 
				//   we may be in the middle of generating a chunk.
				if (m_completedChunkRequestInfoList->empty ())
				{
					//-- We have no requests to clear, so set our state to 
					//   rebuilding and enqueue the requests to build dirty 
					//   chunks
					insertChunkRebuildRequests (*m_invalidateChunkRequestInfoList);

					m_requestThreadMode = RTM2_rebuilding;
				}
				else
				{
					while (!m_completedChunkRequestInfoList->empty ())
					{
						const ChunkRequestInfo& requestInfo = m_completedChunkRequestInfoList->front ();
						if (!requestInfo.m_chunk)
							break;

						delete requestInfo.m_chunk;

						m_completedChunkRequestInfoList->erase (m_completedChunkRequestInfoList->begin ());
					}
				}
			}
			break;

		case RTM2_rebuilding:
			{
				//-- This state means we have invalidated a portion of 
				//   the tree and are waiting for it to be rebuilt. If 
				//   we don't have any more pending requests and the 
				//   terrain level of detail is locked, unlock it to 
				//   allow new level of detail selection to take place.
				
				//-- Wait for all requests to finish
				bool finished = true;
				if (!m_pendingChunkRequestInfoMap->empty ())
				{
					//-- If we have any pending requests, we're not finished
					finished = false;
				}
				else
				{
					//-- We have no pending requests, but we may be working 
					//   on completed requests.
					ChunkRequestInfoList::const_iterator iter = m_completedChunkRequestInfoList->begin ();
					ChunkRequestInfoList::const_iterator end = m_completedChunkRequestInfoList->end ();
					for (; iter != end; ++iter)
					{
						const ChunkRequestInfo& requestInfo = *iter;
						if (!requestInfo.m_chunk)
						{
							finished = false;
							break;
						}
					}
				}

				if (finished)
				{
					//-- Verify that the number of completed requests is the 
					//   same as the number of chunks we wanted to rebuild
					DEBUG_FATAL (m_completedChunkRequestInfoList->size () != m_invalidateChunkRequestInfoList->size (), ("race condition detected in terrain generation thread: m_completedChunkRequestInfoList->size () != m_invalidateChunkRequestInfoList->size ()"));

					//-- Replace the portions of the tree that were just built
					ChunkRequestInfoList::const_iterator iter = m_completedChunkRequestInfoList->begin ();
					ChunkRequestInfoList::const_iterator end = m_completedChunkRequestInfoList->end ();
					for (; iter != end; ++iter)
					{
						const ChunkRequestInfo& requestInfo = *iter;
						NOT_NULL (requestInfo.m_chunk);

						//-- Find the node in the tree
						TerrainQuadTree::Node* const node = getChunkTree ()->findChunkNode (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size);

						//-- Remove the existing chunk
						node->removeChunk (node->getChunk (), true);

						//-- Add the new chunk
						requestInfo.m_chunk->setOwner (getOwner ());
						node->addChunk (requestInfo.m_chunk, requestInfo.m_size);
					}

					//-- Clear lists
					m_completedChunkRequestInfoList->clear ();
					m_invalidateChunkRequestInfoList->clear ();

					//-- We're done!  Set the state to normal and unlock the terrain level of detail creation
					m_requestThreadMode = RTM0_normal;
					m_lockTerrainLevelOfDetail = false;

					//-- Resnap all flora to terrain
					BoxExtent boxExtent;
					boxExtent.setMin (Vector::negativeMaxXYZ);
					boxExtent.setMax (Vector::maxXYZ);
					std::for_each (m_floraManagerList->begin (), m_floraManagerList->end (), VoidBindSecond (VoidMemberFunction (&ClientRadialFloraManager::markExtentDirty), &boxExtent));
				}
			}
			break;
		}
	}
	m_requestCriticalSection.leave ();
}

//-----------------------------------------------------------------

// Finds requests by position and size. insertChunkCreationRequests used to walk the whole completed list and pending
// map for every request, on every frame until the terrain was filled in, while holding the lock the build thread needs.
// With thousands of requests that took up to a second a frame. One table for each call gives the same answers.
class ChunkRequestTable
{
public:
	typedef ClientProceduralTerrainAppearance::ChunkRequestInfo ChunkRequestInfo;
	typedef ClientProceduralTerrainAppearance::ChunkRequestInfoMap ChunkRequestInfoMap;

	struct Slot
	{
		int m_x;
		int m_z;
		int m_size; // 0: empty, no chunk has this size
		bool m_completed;
		ChunkRequestInfoMap::iterator m_pending;
	};

	// Room for this many requests at half load.
	explicit ChunkRequestTable (size_t const requests) :
		m_slots (),
		m_mask (0)
	{
		size_t slots = 16;
		while (slots < requests * 2)
			slots *= 2;
		Slot const empty = { 0, 0, 0, false, ChunkRequestInfoMap::iterator () };
		m_slots.resize (slots, empty);
		m_mask = slots - 1;
	}

	// The request's slot, or the empty one where it belongs.
	Slot & find (ChunkRequestInfo const & requestInfo)
	{
		size_t h = static_cast<size_t> (requestInfo.m_x) * 73856093u ^ static_cast<size_t> (requestInfo.m_z) * 19349663u ^ static_cast<size_t> (requestInfo.m_size) * 83492791u;
		h ^= h >> 15;
		for (;; ++h)
		{
			Slot & slot = m_slots [h & m_mask];
			if (!slot.m_size || (slot.m_x == requestInfo.m_x && slot.m_z == requestInfo.m_z && slot.m_size == requestInfo.m_size))
				return slot;
		}
	}

	static void set (Slot & slot, ChunkRequestInfo const & requestInfo, bool const completed, ChunkRequestInfoMap::iterator const pending)
	{
		slot.m_x = requestInfo.m_x;
		slot.m_z = requestInfo.m_z;
		slot.m_size = requestInfo.m_size;
		slot.m_completed = completed;
		slot.m_pending = pending;
	}

private:
	std::vector<Slot> m_slots;
	size_t m_mask;
};

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::insertChunkCreationRequests (const ChunkRequestInfoList& requestInfoList)
{
	// todo: make non-multithread terrain queue up requests and amortize chunk creation over time in single thread
	DEBUG_FATAL (!ms_multiThreadedTerrainGeneration, ("insertChunkCreationRequests should only be called for multi-threaded terrain.\n"));

	if (orderRequests ())
	{
		//-- The list names every tile that is still missing, so it replaces what was waiting: tiles nobody wants any more
		//   are dropped, and the rest takes its new place. Sorted before the lock, so the workers keep going meanwhile.
		ChunkRequestInfoMap requests;
		ChunkRequestTable table (requestInfoList.size ());
		for (ChunkRequestInfoList::const_iterator i = requestInfoList.begin (); i != requestInfoList.end (); ++i)
			ChunkRequestTable::set (table.find (*i), *i, false, requests.insert (std::make_pair (i->m_priority, *i)));

		m_requestCriticalSection.enter ();

			//-- finished or being built, but not in the tree yet
			for (ChunkRequestInfoList::const_iterator i = m_completedChunkRequestInfoList->begin (); i != m_completedChunkRequestInfoList->end (); ++i)
			{
				ChunkRequestTable::Slot const & slot = table.find (*i);
				if (slot.m_size)
					requests.erase (slot.m_pending);
			}

			m_pendingChunkRequestInfoMap->swap (requests);

			if (!m_pendingChunkRequestInfoMap->empty ())
				openRequestGates ();

		m_requestCriticalSection.leave ();
		return;
	}

	int numberOfRequests = 0;

	m_requestCriticalSection.enter ();
	{
		int lowPriority = 9999999;

		ChunkRequestTable table (m_completedChunkRequestInfoList->size () + m_pendingChunkRequestInfoMap->size () + requestInfoList.size ());
		for (ChunkRequestInfoList::const_iterator i = m_completedChunkRequestInfoList->begin (); i != m_completedChunkRequestInfoList->end (); ++i)
			ChunkRequestTable::set (table.find (*i), *i, true, m_pendingChunkRequestInfoMap->end ());
		for (ChunkRequestInfoMap::iterator i = m_pendingChunkRequestInfoMap->begin (); i != m_pendingChunkRequestInfoMap->end (); ++i)
		{
			ChunkRequestTable::Slot & slot = table.find (i->second);
			if (!slot.m_size)
				ChunkRequestTable::set (slot, i->second, false, i);
		}

		ChunkRequestInfoList::const_iterator iter = requestInfoList.begin ();
		for (; iter != requestInfoList.end (); ++iter)
		{
			const ChunkRequestInfo& requestInfo = (*iter);
			ChunkRequestTable::Slot & slot = table.find (requestInfo);

			//-- if it is already on the completed set, skip it
			if (slot.m_size && slot.m_completed)
			{
				continue;
			}

			//-- chunk is already in the tree, please don't build it again!
			if (getChunkTree ()->findChunk (requestInfo.m_x, requestInfo.m_z, requestInfo.m_size) != 0)
				continue;

			//-- request is already on the pending map.  bump up the priority
			if (slot.m_size)
			{
				m_pendingChunkRequestInfoMap->erase (slot.m_pending);

				//-- make a copy
				ChunkRequestInfo newChunkRequestInfo = requestInfo;
				++newChunkRequestInfo.m_priority;
				lowPriority = std::min (lowPriority, newChunkRequestInfo.m_priority);
				slot.m_pending = m_pendingChunkRequestInfoMap->insert (std::make_pair (newChunkRequestInfo.m_priority, newChunkRequestInfo));
			}

			//-- simply add it to the pending set
			else
			{
				lowPriority = std::min (lowPriority, requestInfo.m_priority);
				ChunkRequestTable::set (slot, requestInfo, false, m_pendingChunkRequestInfoMap->insert (std::make_pair (requestInfo.m_priority, requestInfo)));
				++numberOfRequests;
			}
		}

		//-- prune the low priority requests from the list
		//-- todo: a better scheme for handling this... simply replace all requests with incoming?
		if (numberOfRequests && (static_cast<size_t>(numberOfRequests * 2) < m_pendingChunkRequestInfoMap->size ()))
			m_pendingChunkRequestInfoMap->erase (m_pendingChunkRequestInfoMap->begin (), m_pendingChunkRequestInfoMap->lower_bound (lowPriority));
	}

	// signal the worker thread that some new requests are waiting
	if (numberOfRequests)
		openRequestGates ();

	m_requestCriticalSection.leave ();
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::insertChunkRebuildRequests (const ChunkRequestInfoList& requestInfoList)
{
	DEBUG_FATAL (!ms_multiThreadedTerrainGeneration, ("insertChunkRebuildRequests should only be called for multi-threaded terrain.\n"));

	m_requestCriticalSection.enter ();

		//-- put all of the requests on the pending list
		DEBUG_FATAL (!m_pendingChunkRequestInfoMap->empty (), ("race condition detected in terrain generation thread: !m_pendingChunkRequestInfoMap->empty ()"));

		ChunkRequestInfoList::const_iterator iter = requestInfoList.begin ();
		ChunkRequestInfoList::const_iterator end = requestInfoList.end ();
		for (; iter != end; ++iter)
		{
			const ChunkRequestInfo& requestInfo = *iter;
			m_pendingChunkRequestInfoMap->insert (std::make_pair (0, requestInfo));
		}

		//-- signal the worker thread that some new requests are waiting
		openRequestGates ();

	m_requestCriticalSection.leave ();
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::invalidateRegion (const Rectangle2d& extent2d)
{
	m_invalidateRegionList->push_back (extent2d);
}

//-----------------------------------------------------------------

void ClientProceduralTerrainAppearance::clearInvalidRegionList ()
{
	//-- If the list is empty, we have nothing to do
	if (m_invalidateRegionList->empty ())
		return;

	//-- If we're locked, we should wait until we're not locked so we can process the list again
	if (m_lockTerrainLevelOfDetail)
		return;

	const Rectangle2d extent2d = m_invalidateRegionList->back ();
	m_invalidateRegionList->pop_back ();

	//-- 
	m_requestCriticalSection.enter ();

	//-- Lock the terrain because we need to rebuild what is dirty
	m_lockTerrainLevelOfDetail = true;

	//-- Set our mode to clearing existing requests (we need to clear the list before rebuilding what's dirty)
	DEBUG_FATAL (m_requestThreadMode != RTM0_normal, ("race condition detected in terrain generation thread: m_requestThreadMode != RTM0_normal"));
	m_requestThreadMode = RTM1_clearingRequests;

	//-- Clear out the pending request list
	m_pendingChunkRequestInfoMap->clear ();

	//-- Clear the list of nodes to rebuild within our extent
	DEBUG_FATAL (!m_invalidateChunkRequestInfoList->empty (), ("race condition detected in terrain generation thread: !m_invalidateChunkRequestInfoList->empty ()"));
	m_invalidateChunkRequestInfoList->clear ();
	{
		TerrainQuadTree::Iterator iter = getChunkTree ()->getIterator ();
		TerrainQuadTree::Node* node = 0;

		while ((node = iter.getCurNode ()) != 0)
		{
			const Chunk* const chunk = safe_cast<const Chunk*> (node->getChunk ());
			if (chunk)
			{
				const BoxExtent& boxExtent = chunk->getBoxExtent ();
				const Rectangle2d chunkExtent2d (boxExtent.getMin ().x, boxExtent.getMin ().z, boxExtent.getMax ().x, boxExtent.getMax ().z);
				if (extent2d.intersects (chunkExtent2d))
					m_invalidateChunkRequestInfoList->push_back (ChunkRequestInfo (node->getX (), node->getZ (), node->getSize (), 0));
			}

			IGNORE_RETURN (iter.descend ());
		}
	}

	ms_maximumNumberOfInvalidatedNodes = std::max (ms_maximumNumberOfInvalidatedNodes, static_cast<int> (m_invalidateChunkRequestInfoList->size ()));

	m_requestCriticalSection.leave ();

/*
	while (!m_invalidateNodeList->empty ())
	{
		TerrainQuadTree::Node* const node = m_invalidateNodeList->back ();
		m_invalidateNodeList->pop_back ();
		node->removeChunk (node->getChunk (), true);
	}

	//-- tell the terrain system to kick-off its rebuilding
	initializeLevelOfDetail (5);
	m_levelOfDetail->setDirty (true);
*/
}

//-------------------------------------------------------------------

