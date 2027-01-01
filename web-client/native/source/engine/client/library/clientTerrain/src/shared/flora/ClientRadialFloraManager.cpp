//===================================================================
//
// ClientRadialFloraManager.cpp
// asommers 9-11-2000
//
// copyright 2000, verant interactive
//
//===================================================================

#include "clientTerrain/FirstClientTerrain.h"
#include "clientTerrain/ClientRadialFloraManager.h"

#include "ShownGround.h"

#include "sharedCollision/BoxExtent.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/VoidBindSecond.h"
#include "sharedFoundation/VoidMemberFunction.h"
#include "sharedFoundation/MemoryBlockManager.h"
#include "sharedFoundation/MemoryBlockManagerMacros.h"
#include "sharedMath/Transform.h"
#include "sharedMath/VectorArgb.h"
#include "sharedObject/Object.h"
#include "sharedRandom/RandomGenerator.h"
#include "sharedTerrain/ConfigSharedTerrain.h"
#include "sharedTerrain/TerrainObject.h"
#include "clientGraphics/Camera.h"
#include "clientGraphics/DebugPrimitive.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <string>

//===================================================================
// ClientRadialFloraManager::ClearFloraEntry
//===================================================================

class ClientRadialFloraManager::ClearFloraEntry
{
	MEMORY_BLOCK_MANAGER_INTERFACE_WITH_INSTALL;
	
public:

	const ClientRadialFloraManager::ClearFloraEntryList* m_clearFloraEntryList;
	ClientRadialFloraManager::ClearFloraEntryList        m_clearFloraEntryList_w;

	//-- bounding information
	Vector m_center_w;
	float  m_radius;

public:

	ClearFloraEntry ();
	~ClearFloraEntry ();
};

//===================================================================
// PUBLIC ClientRadialFloraManager::ClearFloraEntry
//===================================================================

MEMORY_BLOCK_MANAGER_IMPLEMENTATION_WITH_INSTALL (ClientRadialFloraManager::ClearFloraEntry, true, 0, 0, 0);

//-------------------------------------------------------------------

ClientRadialFloraManager::ClearFloraEntry::ClearFloraEntry () :
	m_clearFloraEntryList (0),
	m_clearFloraEntryList_w (),
	m_center_w (),
	m_radius (0.f)
{
}

//-------------------------------------------------------------------

ClientRadialFloraManager::ClearFloraEntry::~ClearFloraEntry ()
{
	m_clearFloraEntryList = 0;
}

//===================================================================
// PUBLIC ClientRadialFloraManager::RadialNode
//===================================================================

ClientRadialFloraManager::RadialNode::RadialNode () :
	m_manager (0),
	m_hasFlora (false),
	m_alpha (0),
	m_floraAllowed (false),
	m_normal()
{
}

//-------------------------------------------------------------------
	
ClientRadialFloraManager::RadialNode::~RadialNode ()
{
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::setManager (ClientRadialFloraManager* const manager)
{
	m_manager = manager;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::enabledChanged ()
{
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::setHasFlora (bool hasFlora)
{
	m_hasFlora = hasFlora;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::setFloraAllowed (bool floraAllowed)
{
	m_floraAllowed = floraAllowed;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::setNormal (const Vector& normal)
{
	m_normal = normal;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::RadialNode::setAlpha (float alpha)
{
	DEBUG_FATAL(alpha<0 || alpha>1, ("RadialNode alpha out of range (<0 || >1)"));
	m_alpha = static_cast<uint8>(alpha*255.0f);
}

//===================================================================
// STATIC PUBLIC ClientRadialFloraManager
//===================================================================

namespace ClientRadialFloraManagerNamespace
{
	typedef std::map<const Object*, ClientRadialFloraManager::ClearFloraEntry*> ClearFloraEntryMap;
	ClearFloraEntryMap ms_clearFloraEntryMap;

	// ----------------------------------------------------------------------------------------------

	struct TestClearFloraEntry
	{
		ClientRadialFloraManager::ClearFloraEntry *entry;
		Vector m_center_w;
		float  m_radius;
	};

	typedef std::vector<TestClearFloraEntry> TestClearFloraEntryVector;

	void _updateClearFloraEntryVector(Vector origin, float maximumDistance);

	static TestClearFloraEntryVector clearFloraEntries_w;

	// ----------------------------------------------------------------------------------------------

	bool               ms_renderClearFloraEntryMap;
	bool               ms_debugReport;

	void debugReport ();
}

using namespace ClientRadialFloraManagerNamespace;

//-------------------------------------------------------------------

namespace
{
	bool s_followShownGround = true;

	// Valid inside one update () only. Plants are updated by one thread.
	ShownGround s_shownGround;
}

bool ClientRadialFloraManager::followsShownGround ()
{
	return s_followShownGround;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::install ()
{
	s_followShownGround = ConfigFile::getKeyBool ("ClientTerrain", "plantsLocal", true);
	ClearFloraEntry::install ();
	DebugFlags::registerFlag (ms_renderClearFloraEntryMap, "ClientTerrain", "renderClearFloraEntryMap");
	DebugFlags::registerFlag (ms_debugReport, "ClientTerrain", "reportClientRadialFloraManager", debugReport);
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::addClearFloraObject (const Object* const object, const ClearFloraEntryList& clearFloraEntryList)
{
	ClearFloraEntry* const clearFloraEntry = new ClearFloraEntry;

	//-- save off original list
	clearFloraEntry->m_clearFloraEntryList = &clearFloraEntryList;

	//-- transform object space points into world space and create a bounding circle
	clearFloraEntry->m_clearFloraEntryList_w.reserve (clearFloraEntryList.size ());

	float largestRadius = 0.f;

	uint i;
	for (i = 0; i < clearFloraEntryList.size (); ++i)
	{
		const Vector center (object->rotateTranslate_o2w (clearFloraEntryList [i].first));
		const Vector center_w (center.x, 0.f, center.z);

		const float  radius = clearFloraEntryList [i].second;

		clearFloraEntry->m_clearFloraEntryList_w.push_back (std::make_pair (center_w, radius));
		clearFloraEntry->m_center_w += center_w;
		largestRadius = std::max (largestRadius, radius);
	}

	clearFloraEntry->m_center_w /= static_cast<float> (i);

	float largestDistanceToCenter = 0.f;
	
	for (i = 0; i < clearFloraEntry->m_clearFloraEntryList_w.size (); ++i)
	{
		const float largestDistanceToCenterSquared = clearFloraEntry->m_center_w.magnitudeBetweenSquared (clearFloraEntry->m_clearFloraEntryList_w [i].first);
		largestDistanceToCenter = std::max (largestDistanceToCenter, largestDistanceToCenterSquared);
	}

	largestDistanceToCenter = sqrt (largestDistanceToCenter);

	clearFloraEntry->m_radius = largestRadius + largestDistanceToCenter;

	//-- insert into the flora map
	ms_clearFloraEntryMap.insert (std::make_pair (object, clearFloraEntry));

	clearFloraEntries_w.clear(); // safety fallback to avoid crashes. This *shouldn't* be needed.
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::removeClearFloraObject (const Object* const object)
{
	ClearFloraEntryMap::iterator iter = ms_clearFloraEntryMap.find (object);
	if (iter != ms_clearFloraEntryMap.end ())
	{
		delete iter->second;
		ms_clearFloraEntryMap.erase (iter);
	}

	clearFloraEntries_w.clear(); // safety fallback to avoid crashes. This *shouldn't* be needed.
}

//-------------------------------------------------------------------

bool ClientRadialFloraManager::getClearFloraArea (const Object* const object, Rectangle2d& area)
{
	ClearFloraEntryMap::iterator const iter = ms_clearFloraEntryMap.find (object);
	if (iter == ms_clearFloraEntryMap.end ())
		return false;

	ClearFloraEntry const & entry = *iter->second;
	area = Rectangle2d (entry.m_center_w.x - entry.m_radius, entry.m_center_w.z - entry.m_radius,
		entry.m_center_w.x + entry.m_radius, entry.m_center_w.z + entry.m_radius);
	return true;
}

//===================================================================
// PUBLIC ClientRadialFloraManager
//===================================================================

// Preserve the 640 m first-entry lattice as the view radius changes. The
// anchor is the first reference position, not the center of the latest ring.
struct ClientRadialFloraManager::StablePlacement
{
    struct Cell { int x,z; };
    struct Change { int slot,x,z; };
    float const tile;
    float const border;
    float const jitter;
    uint32 const seed;
    int const block;
    bool anchored;
    float anchorX,anchorZ;
    int lastX,lastZ,span;
    float maxBlock2;
    std::vector<float> bases;
    std::vector<uint32> packed;
    std::vector<Cell> relative;
    std::vector<int> map;
    std::vector<int> unused;
    std::vector<Change> changes;

    static uint32 mix(uint32 s)
    {
        s ^= s >> 16; s *= 0x7feb352du; s ^= s >> 15; s *= 0x846ca68bu;
        return s ^ (s >> 16);
    }

    static float noise(uint32 s)
    {
        return static_cast<float>(mix(s) & 0xffffffu)*(1.f/16777216.f);
    }

    // The full-radius generator adds its initial origin (1280 m) to each
    // position. All resulting coordinates are in [512,2048), hence multiples
    // of 1/16384 m. Store the difference from the rounded tile origin exactly.
    StablePlacement(float t,float b,uint32 s) :
        tile(t),border(b),jitter(t-2.f*b),seed(s),block(t<1.f?8:2),
        anchored(false),anchorX(0),anchorZ(0),lastX(0),lastZ(0),span(0),maxBlock2(0)
    {
        float const side=640.f/tile;
        for (float i=-side;i<side;i+=1.f)
            bases.push_back(i*tile+border);
        RandomGenerator rng(s);
        packed.reserve(bases.size()*bases.size());
        for (size_t x=0;x<bases.size();++x)
            for (size_t z=0;z<bases.size();++z)
            {
                uint32 const a=delta(x,rng.randomReal(jitter));
                uint32 const b2=delta(z,rng.randomReal(jitter));
                packed.push_back(a|(b2<<16));
            }
    }
    uint32 delta(size_t i,float j) const
    {
        float const p=(bases[i]+j)+1280.f;
        float const b=bases[i]+1280.f;
        uint32 const q=static_cast<uint32>((p-b)*16384.f);
        DEBUG_FATAL(q>65535u,("stable flora packing overflow"));
        return q;
    }
    float axis(size_t i,uint32 q) const
    {
        return ((bases[i]+1280.f)+static_cast<float>(q)*(1.f/16384.f))-1280.f;
    }
    void position(int x,int z,float &px,float &pz) const
    {
        int const n=static_cast<int>(bases.size());
        if (x>=0 && x<n && z>=0 && z<n)
        {
            uint32 const q=packed[x*n+z];
            px=anchorX-axis(x,q&65535u);
            pz=anchorZ-axis(z,q>>16);
            return;
        }
        // Beyond the initial square continue in world cells without repeating
        // the table or depending on teleport history.
        uint32 const h=seed ^ (static_cast<uint32>(x)*0x9e3779b1u) ^ (static_cast<uint32>(z)*0x85ebca77u);
        px=anchorX-((x-640.f/tile)*tile+border+jitter*noise(h));
        pz=anchorZ-((z-640.f/tile)*tile+border+jitter*noise(h^0xa1e731cdu));
    }

    // A disk of blocks plus one diagonal of slack, rather than allocating
    // object nodes for the unused corners of a square. Rebuild only the block
    // map on slider changes. Keep the anchor and canonical RNG sequence.
    int resize(float radius)
    {
        float const range=(radius+.01f)/(block*tile)+1.415f;
        maxBlock2=range*range;
        int const half=static_cast<int>(ceilf(range));
        span=2*half+1;
        relative.clear();
        map.assign(span*span,-1);
        unused.clear();
        for (int x=-half;x<=half;++x)
            for (int z=-half;z<=half;++z)
                if (x*x+z*z<=maxBlock2)
                {
                    Cell const cell={x,z};
                    unused.push_back(static_cast<int>(relative.size()));
                    relative.push_back(cell);
                }
        return static_cast<int>(relative.size())*block*block;
    }

    int &entry(int x,int z)
    {
        return map[((x%span+span)%span)*span+((z%span+span)%span)];
    }

    void move(float x,float z)
    {
        changes.clear();
        if (!anchored)
        {
            anchorX=x;
            anchorZ=z;
            anchored=true;
        }
        int const cx=static_cast<int>(floorf((anchorX+640.f-x)/(block*tile)));
        int const cz=static_cast<int>(floorf((anchorZ+640.f-z)/(block*tile)));
        if (unused.empty())
        {
            if (cx==lastX && cz==lastZ)
                return;
            for (size_t i=0;i<relative.size();++i)
            {
                int const bx=lastX+relative[i].x,bz=lastZ+relative[i].z;
                float const dx=static_cast<float>(bx-cx),dz=static_cast<float>(bz-cz);
                if (dx*dx+dz*dz>maxBlock2)
                {
                    int &old=entry(bx,bz);
                    DEBUG_FATAL(old<0,("lost stable flora block"));
                    unused.push_back(old);
                    old=-1;
                }
            }
        }
        for (size_t i=0;i<relative.size();++i)
        {
            int const bx=cx+relative[i].x,bz=cz+relative[i].z;
            int &current=entry(bx,bz);
            if (current<0)
            {
                DEBUG_FATAL(unused.empty(),("stable flora pool overflow"));
                current=unused.back();
                unused.pop_back();
                Change const c={current,bx*block,bz*block};
                changes.push_back(c);
            }
        }
        DEBUG_FATAL(!unused.empty(),("stable flora pool underflow"));
        lastX=cx;
        lastZ=cz;
    }
};

ClientRadialFloraManager::ClientRadialFloraManager (const ClientProceduralTerrainAppearance& terrainAppearance, const bool& enabled, float minimumDistance, float const & maximumDistance) :
	FloraManager (),
	m_debugName (new std::string),
	m_enabled (enabled),
	m_lastEnabled(enabled),
	m_marshUnderstory(false),
	m_marshGridSize(0),
	m_marshLastLimit(-1.f),
	m_terrainAppearance (terrainAppearance),
	m_mapHalfWidthInMeters(terrainAppearance.getMapWidthInMeters()*.5f),
	m_minimumDistance (minimumDistance),
	m_maximumDistance (maximumDistance),
	m_lastMaximumDistance (maximumDistance),
	m_floraTileSize (8.f),
	m_floraTileBorderIgnoreDistance (2.f),
	m_seed (0),
	m_oldOrigin (Vector (maximumDistance * 2.f, 0.f, maximumDistance * 2.f)),
    m_stablePlacement(0)
{
	DEBUG_FATAL (minimumDistance >= maximumDistance, ("minimumDistance (%1.2f) >= maximumDistance (%1.2f)", minimumDistance, maximumDistance));
}

//-------------------------------------------------------------------
	
ClientRadialFloraManager::~ClientRadialFloraManager ()
{
    delete m_stablePlacement;
	delete m_debugName;
	m_debugName = 0;

	RadialNodeList::iterator rni;
	for (rni=m_radialNodeList.begin();rni!=m_radialNodeList.end();++rni)
	{
		delete rni->nodePointer;
	}
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::setDebugName (const std::string& debugName)
{
	*m_debugName = debugName;
}

//-------------------------------------------------------------------

bool ClientRadialFloraManager::isEnabled () const
{
	return m_enabled;
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::_constructRadialNodeReference(RadialNodeReference &o_ref, RadialNode *node)
{
	Vector position = node->getPosition();

	o_ref.nodePointer=node;
	o_ref.position_x = position.x;
	o_ref.position_z = position.z;
	o_ref.floraAllowed = node->getFloraAllowed();
	o_ref.hasFlora = node->getHasFlora();
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::_addRadialNode(RadialNode *newRadialNode)
{
	RadialNodeReference ref;
	_constructRadialNodeReference(ref, newRadialNode);
	m_radialNodeList.push_back(ref);
}

//-------------------------------------------------------------------

#ifdef _DEBUG
void ClientRadialFloraManager::_verifyRadialNodeReference(const RadialNodeReference &reference) const
{
	const RadialNode *node = reference.nodePointer;
	Vector position = node->getPosition();
	bool floraAllowed = node->getFloraAllowed();
	bool hasFlora = node->getHasFlora();

	DEBUG_FATAL(reference.position_x!=position.x || reference.position_z!=position.z, ("Reference position does not match."));
	DEBUG_FATAL(floraAllowed!=reference.floraAllowed, ("Reference floraAllowed flag does not match."));
	DEBUG_FATAL(hasFlora!=reference.hasFlora, ("Reference hasFlora flag does not match."));
}
#endif

//-------------------------------------------------------------------

void ClientRadialFloraManager::initialize (float floraTileSize, float floraTileBorderIgnoreDistance, uint32 seed)
{
	DEBUG_FATAL (floraTileSize < 0.5f, ("floraTileSize (%1.2f) < 0.5f", floraTileSize));
	if (floraTileSize - 2.f * floraTileBorderIgnoreDistance <= 0.f)
	{
		DEBUG_WARNING (true, ("floraTileBorderIgnoreDistance (%1.2f) must be less than 1/2 the floraTileSize (%1.2f)", floraTileBorderIgnoreDistance, floraTileSize));
		floraTileBorderIgnoreDistance = 0.f;
	}

	m_floraTileSize = floraTileSize;
	m_floraTileBorderIgnoreDistance = floraTileBorderIgnoreDistance;
	m_seed = seed;

    // Separate option. Leave the authored far manager and the explicitly
    // seeded marsh understory on their original placement paths.
    if (!m_marshUnderstory && (*m_debugName=="FloraDynamicNear" || *m_debugName=="FloraStaticNonCollidable") &&
        ConfigFile::getKeyBool("ClientTerrain","stableFloraPlacement",false) &&
        floraTileSize>=.5f && floraTileSize<=16.f && floraTileBorderIgnoreDistance>=0.f &&
        floraTileSize-2.f*floraTileBorderIgnoreDistance<3.99f && m_maximumDistance>=0.f && m_maximumDistance<=1024.f)
    {
        if (!m_stablePlacement)
            m_stablePlacement=new StablePlacement(floraTileSize,floraTileBorderIgnoreDistance,seed);
        int const count=m_stablePlacement->resize(m_maximumDistance);
        m_marshLastLimit=-1.f;
        m_radialNodeList.reserve(count);
        for (int i=0;i<count;++i)
        {
            RadialNode *const item=createRadialNode(Vector::zero);
            item->setManager(this);
            _addRadialNode(item);
        }
        return;
    }
    if (m_stablePlacement)
    {
        delete m_stablePlacement;
        m_stablePlacement=0;
    }


	if (m_marshUnderstory)
	{
		// One slot per world cell intersecting the active disk's bounding box.
		// Border jitter guarantees an 18 x 18 upper bound at 32 m / 3.7 m.
		m_marshGridSize = 1 + static_cast<int>(ceilf((2.f * (m_maximumDistance - floraTileBorderIgnoreDistance)) / floraTileSize));
		m_marshLastLimit = -1.f;
		m_radialNodeList.reserve(m_marshGridSize * m_marshGridSize);
		for (int slot = 0; slot < m_marshGridSize * m_marshGridSize; ++slot)
		{
			RadialNode * const node = createRadialNode(Vector::zero);
			node->setManager(this);
			_addRadialNode(node);
		}
		return;
	}

#ifdef _DEBUG
	int numberOfFlora = 0;
#endif

	//-- place the radial nodes on a fixed grid spaced within the tile. make sure to ignore whatever ignore distance is specified
	RandomGenerator random (seed);

	const float side = m_maximumDistance / floraTileSize;

	float i;
	for (i = -side; i < side; i += 1.f)
	{
		float j;
		for (j = -side; j < side; j += 1.f)
		{
			const float dx = random.randomReal (floraTileSize - 2.f * floraTileBorderIgnoreDistance);
			const float dz = random.randomReal (floraTileSize - 2.f * floraTileBorderIgnoreDistance);
			const Vector position (i * floraTileSize + floraTileBorderIgnoreDistance + dx, 0.f, j * floraTileSize + floraTileBorderIgnoreDistance + dz);

			//-- only add the point if it is within the circle
			if (position.magnitudeSquared () < sqr (m_maximumDistance))
			{
				RadialNode *newRadialNode = createRadialNode(position + m_oldOrigin);
				_addRadialNode(newRadialNode);
				newRadialNode->setManager (this);

#ifdef _DEBUG
				++numberOfFlora;
#endif
			}
		}
	}

	//-- mark this new region as dirty
	Rectangle2d rectangle;
	rectangle.x0 = -8192.f;
	rectangle.y0 = -8192.f;
	rectangle.x1 =  8192.f;
	rectangle.y1 =  8192.f;
	m_regionList.push_back (rectangle);
	
	DEBUG_REPORT_LOG_PRINT(ConfigSharedTerrain::getDebugReportLogPrint (), ("[%s] - %i pieces of created; radius=%1.2f; tileSize=%1.2f\n", m_debugName->c_str () ? m_debugName->c_str () : "unnamed", numberOfFlora, m_maximumDistance, floraTileSize));
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::markRegionDirty (const Rectangle2d& rectangle)
{
	m_regionList.push_back (rectangle);
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::markGroundShown (const std::vector<Rectangle2d>& areas)
{
	// Nobody reads the list while the plants are not drawn. Do not let it grow.
	if (m_shownList.size () + areas.size () > 65536)
	{
		m_shownList.clear ();
		markRegionDirty (Rectangle2d (-8192.f, -8192.f, 8192.f, 8192.f));
		return;
	}

	m_shownList.insert (m_shownList.end (), areas.begin (), areas.end ());
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::markExtentDirty (const BoxExtent* const extent)
{
	NOT_NULL (extent);

	Rectangle2d rectangle;
	rectangle.x0 = extent->getMin ().x;
	rectangle.y0 = extent->getMin ().z;
	rectangle.x1 = extent->getMax ().x;
	rectangle.y1 = extent->getMax ().z;
	markRegionDirty (rectangle);
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::maximumDistanceChanged ()
{
	m_regionList.clear ();
	m_shownList.clear ();

	RadialNodeList::iterator rni;
	for (rni=m_radialNodeList.begin();rni!=m_radialNodeList.end();++rni)
	{
		delete rni->nodePointer;
	}
	m_radialNodeList.clear ();

	initialize (m_floraTileSize, m_floraTileBorderIgnoreDistance, m_seed);
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::initializeAgain (float const floraTileSize, float const floraTileBorderIgnoreDistance)
{
	// The places are computed for one tile size.
	delete m_stablePlacement;
	m_stablePlacement = 0;

	m_floraTileSize = floraTileSize;
	m_floraTileBorderIgnoreDistance = floraTileBorderIgnoreDistance;
	m_lastMaximumDistance = m_maximumDistance;
	maximumDistanceChanged ();
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::initializeAgain ()
{
	initializeAgain (m_floraTileSize, m_floraTileBorderIgnoreDistance);
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::alter (float time)
{
	UNREF(time);

	if (m_lastEnabled != isEnabled ())
	{
		m_lastEnabled = isEnabled ();

		RadialNodeList::iterator rni;
		for (rni=m_radialNodeList.begin();rni!=m_radialNodeList.end();++rni)
		{
			rni->nodePointer->enabledChanged();
		}
	}

	if (!isEnabled ())
	{
		return;
	}

	if (m_lastMaximumDistance != m_maximumDistance)
	{
		m_lastMaximumDistance = m_maximumDistance;

		maximumDistanceChanged ();
	}
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::preRender (const Camera* const /*camera*/)
{
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::draw () const
{
#ifdef _DEBUG
	const Camera& camera = ShaderPrimitiveSorter::getCurrentCamera ();

	if (ms_renderClearFloraEntryMap)
	{
		ClearFloraEntryMap::iterator iter = ms_clearFloraEntryMap.begin ();
		ClearFloraEntryMap::iterator end = ms_clearFloraEntryMap.end ();
		for (; iter != end; ++iter)
		{
			const ClearFloraEntry* const clearFloraEntry = iter->second;

			{
				Vector center = clearFloraEntry->m_center_w;
				TerrainObject::getConstInstance ()->getHeight (center, center.y);

				CircleDebugPrimitive* const debugPrimitive = new CircleDebugPrimitive(CircleDebugPrimitive::S_none, Transform::identity, center, clearFloraEntry->m_radius, 20);
				debugPrimitive->setColor (VectorArgb::solidWhite);
				camera.addDebugPrimitive (debugPrimitive);
			}

			uint i;
			for (i = 0; i < clearFloraEntry->m_clearFloraEntryList_w.size (); ++i)
			{
				Vector center = clearFloraEntry->m_clearFloraEntryList_w [i].first;
				TerrainObject::getConstInstance ()->getHeight (center, center.y);

				CircleDebugPrimitive* const debugPrimitive = new CircleDebugPrimitive(CircleDebugPrimitive::S_none, Transform::identity, center, clearFloraEntry->m_clearFloraEntryList_w [i].second, 20);
				debugPrimitive->setColor (VectorArgb::solidYellow);
				camera.addDebugPrimitive (debugPrimitive);
			}
		}
	}
#endif
}

//-------------------------------------------------------------------

bool ClientRadialFloraManager::collide (const Vector& /*start_w*/, const Vector& /*end_w*/, CollisionInfo& /*result*/) const
{
	return false;
}

//-------------------------------------------------------------------

bool ClientRadialFloraManager::approximateCollide (const Vector& /*start_w*/, const Vector& /*end_w*/, CollisionInfo& /*result*/) const
{
	return false;
}

//===================================================================
// STATIC PROTECTED ClientRadialFloraManager
//===================================================================

bool ClientRadialFloraManager::shouldClearFlora(float positionX, float positionZ, float mapHalfWidthInMeters)
{
	//-- check x and z
	if (  positionX> mapHalfWidthInMeters 
		|| positionZ> mapHalfWidthInMeters
		|| positionX<-mapHalfWidthInMeters
		|| positionZ<-mapHalfWidthInMeters
		)
	{
		return false;
	}

	if (clearFloraEntries_w.empty())
	{
		return false;
	}

	const Vector position2d (positionX, 0.f, positionZ);

	TestClearFloraEntry * iter = &clearFloraEntries_w[0];
	TestClearFloraEntry * stop = iter + clearFloraEntries_w.size();

	for (;iter!=stop; ++iter)
	{
		const TestClearFloraEntry &testEntry = *iter;

		//-- check to see if within the global sphere
		if (testEntry.m_center_w.magnitudeBetweenSquared (position2d) < sqr (testEntry.m_radius))
		{
			const ClearFloraEntry* const clearFloraEntry = testEntry.entry;

			//-- check to see if within any of the smaller spheres
			uint i;
			for (i = 0; i < clearFloraEntry->m_clearFloraEntryList_w.size (); ++i)
				if (clearFloraEntry->m_clearFloraEntryList_w [i].first.magnitudeBetweenSquared (position2d) < sqr (clearFloraEntry->m_clearFloraEntryList_w [i].second))
					return true;
		}
	}

	return false;
}

//===================================================================
// PROTECTED ClientRadialFloraManager
//===================================================================

bool ClientRadialFloraManager::createFlora (float positionX, float positionZ, RadialNode* radialNode, bool& floraAllowed) const
{
	UNREF (positionX);
	UNREF (positionZ);
	UNREF (radialNode);
	UNREF (floraAllowed);
	DEBUG_FATAL (true, ("this should not be called"));

	return false;  //lint !e527  //-- unreachable
}  //lint !e1764  //-- floraAllowed could be made a const reference

//-------------------------------------------------------------------

ClientRadialFloraManager::RadialNode* ClientRadialFloraManager::createRadialNode (const Vector& position) const
{
	UNREF (position);
	DEBUG_FATAL (true, ("this should not be called"));

	return 0;  //lint !e527  //-- unreachable
}

//===================================================================
// STATIC PRIVATE ClientRadialFloraManager
//===================================================================

void ClientRadialFloraManager::clearRegionList () const
{
	m_regionList.clear ();
	m_shownList.clear ();
}

//-------------------------------------------------------------------

bool ClientRadialFloraManager::isWithinDirtyRegion (float x, float y) const
{
	for (RegionList::iterator iterator = m_regionList.begin (); iterator != m_regionList.end (); ++iterator)
		if ((*iterator).isWithin (x, y))
			return true;

	return s_shownGround.isMarked (x, y);
}

//-------------------------------------------------------------------

void ClientRadialFloraManagerNamespace::_updateClearFloraEntryVector(Vector origin, float maximumDistance)
{
	clearFloraEntries_w.clear();

	const Vector position2d (origin.x, 0.f, origin.z);

	ClearFloraEntryMap::iterator iter = ms_clearFloraEntryMap.begin ();
	for (; iter != ms_clearFloraEntryMap.end (); ++iter)
	{
		ClientRadialFloraManager::ClearFloraEntry* const clearFloraEntry = iter->second;

		float dist = clearFloraEntry->m_center_w.magnitudeBetween(position2d);

		//-- check to see if within the global sphere
		if (dist - maximumDistance < clearFloraEntry->m_radius)
		{
			TestClearFloraEntry testEntry;
			testEntry.entry=clearFloraEntry;
			testEntry.m_center_w=clearFloraEntry->m_center_w;
			testEntry.m_radius=clearFloraEntry->m_radius;
			clearFloraEntries_w.push_back(testEntry);
		}
	}
}

//-------------------------------------------------------------------

void ClientRadialFloraManager::suspendMarshGrid ()
{
	// Disable or loss of the reference must detach before occupancy changes.
	if (m_marshLastLimit >= 0.f)
	{
		for (RadialNodeList::iterator i=m_radialNodeList.begin(); i!=m_radialNodeList.end(); ++i)
		{
			if (i->hasFlora)
				i->nodePointer->setHasFlora(false);
			i->nodePointer->setFloraAllowed(false);
			i->hasFlora = i->floraAllowed = false;
		}
		m_marshLastLimit = -1.f;
	}
	clearRegionList();
}

namespace
{
	float marshCellJitter(uint32 seed)
	{
		seed ^= seed >> 16;
		seed *= 0x7feb352du;
		seed ^= seed >> 15;
		seed *= 0x846ca68bu;
		seed ^= seed >> 16;
		return static_cast<float>(seed & 0xffffu) / 65535.f;
	}
}

void ClientRadialFloraManager::moveMarshGrid (Vector const & origin) const
{
	// A returning player sees the same stems regardless of the route. The
	// modulo slots wrap exclusively outside the fade radius, even at x,z < 0.
	float const reach = m_maximumDistance - m_floraTileBorderIgnoreDistance;
	int const x0 = static_cast<int>(floorf((origin.x - reach) / m_floraTileSize));
	int const z0 = static_cast<int>(floorf((origin.z - reach) / m_floraTileSize));
	int const oldX = static_cast<int>(floorf((m_oldOrigin.x - reach) / m_floraTileSize));
	int const oldZ = static_cast<int>(floorf((m_oldOrigin.z - reach) / m_floraTileSize));
	if (m_marshLastLimit >= 0.f && x0 == oldX && z0 == oldZ)
		return;

	int const n = m_marshGridSize;
	float const jitter = m_floraTileSize - 2.f * m_floraTileBorderIgnoreDistance;
	for (int x=x0; x<x0+n; ++x)
		for (int z=z0; z<z0+n; ++z)
		{
			if (m_marshLastLimit >= 0.f && x >= oldX && x < oldX+n && z >= oldZ && z < oldZ+n)
				continue;
			int const slot = ((x % n + n) % n) * n + ((z % n + n) % n);
			RadialNodeReference & ref = m_radialNodeList[slot];
			if (ref.hasFlora)
				ref.nodePointer->setHasFlora(false);
			ref.nodePointer->setFloraAllowed(false);
			ref.hasFlora = ref.floraAllowed = false;
			uint32 const seed = m_seed ^ (static_cast<uint32>(x) * 0x9e3779b1u) ^ (static_cast<uint32>(z) * 0x85ebca77u);
			ref.position_x = x * m_floraTileSize + m_floraTileBorderIgnoreDistance + jitter * marshCellJitter(seed);
			ref.position_z = z * m_floraTileSize + m_floraTileBorderIgnoreDistance + jitter * marshCellJitter(seed ^ 0xa1e731cdu);
			ref.nodePointer->setPosition(Vector(ref.position_x, 0.f, ref.position_z));
		}
}

//-------------------------------------------------------------------

float ClientRadialFloraManager::stableVariation(float x,float z,uint32 lane) const
{
    int const a=static_cast<int>(floorf(x*4096.f));
    int const b=static_cast<int>(floorf(z*4096.f));
    return StablePlacement::noise(m_seed ^ (static_cast<uint32>(a)*0x9e3779b1u) ^
        (static_cast<uint32>(b)*0x85ebca77u) ^ lane);
}

void ClientRadialFloraManager::moveStableGrid(Vector const &origin) const
{
    StablePlacement &grid=*m_stablePlacement;
    grid.move(origin.x,origin.z);
    int const n=grid.block;
    for (size_t i=0;i<grid.changes.size();++i)
    {
        StablePlacement::Change const &c=grid.changes[i];
        for (int a=0;a<n;++a)
            for (int b=0;b<n;++b)
            {
                RadialNodeReference &r=m_radialNodeList[(c.slot*n+a)*n+b];
                if (r.hasFlora)
                    r.nodePointer->setHasFlora(false);
                r.nodePointer->setFloraAllowed(false);
                r.hasFlora=r.floraAllowed=false;
                grid.position(c.x+a,c.z+b,r.position_x,r.position_z);
                r.nodePointer->setPosition(Vector(r.position_x,0.f,r.position_z));
            }
    }
}

void ClientRadialFloraManager::update (const Vector& origin) const
{
	const Vector newOrigin (origin.x, 0.f, origin.z);
	if (m_radialNodeList.empty())
	{
		m_oldOrigin = newOrigin;
		return;
	}

	bool const anchored = m_marshUnderstory || m_stablePlacement;
    float const limit = m_marshUnderstory ? std::min(m_maximumDistance,
		std::max(0.f, ClientProceduralTerrainAppearance::getStaticNonCollidableFloraDistance())) : m_maximumDistance;

	// Changed ground outside the circle concerns no plant here.
	s_shownGround.end ();
	if (!m_shownList.empty ())
	{
		s_shownGround.begin (newOrigin.x, newOrigin.z, m_maximumDistance);
		for (RegionList::const_iterator area = m_shownList.begin (); area != m_shownList.end (); ++area)
			s_shownGround.add (area->x0, area->y0, area->x1, area->y1);
		m_shownList.clear ();
	}
	bool const groundChanged = !m_regionList.empty () || s_shownGround.any ();

	if (newOrigin == m_oldOrigin && !groundChanged && (!anchored || limit == m_marshLastLimit))
	{
		return;
	}

	float mapHalfWidthInMeters = m_mapHalfWidthInMeters;
	float maxDistSqr = sqr(limit);
	if (anchored)
	{
        if (m_stablePlacement)
            moveStableGrid(newOrigin);
        else
            moveMarshGrid(newOrigin);
		m_marshLastLimit = limit;
	}
	RadialNodeReference *ri = &m_radialNodeList[0];
	RadialNodeReference *const ristop = ri + m_radialNodeList.size();

	bool clearEntriesReady = !anchored;
	if (clearEntriesReady)
		_updateClearFloraEntryVector(origin, m_maximumDistance);

	for (;ri!=ristop;++ri)
	{
	#ifdef _DEBUG
		_verifyRadialNodeReference(*ri);
	#endif

		RadialNode* const radialNode = ri->nodePointer;

		bool         needsHeightSet = false;

		float        magSqr = sqr(ri->position_x-newOrigin.x) + sqr(ri->position_z-newOrigin.z);
		bool         outsideCircle  = magSqr > maxDistSqr;

		if (anchored && (magSqr >= maxDistSqr || limit <= m_minimumDistance))
		{
			if (ri->hasFlora)
				radialNode->setHasFlora(false);
			if (ri->floraAllowed)
				radialNode->setFloraAllowed(false);
			ri->hasFlora = ri->floraAllowed = false;
			continue;
		}

		Vector position;

		DEBUG_FATAL(!ri->floraAllowed && ri->hasFlora, ("Node has flora when its not allowed."));

		//-- see if we need to replace a RadialNode
		// The small decorative ring must also reassess clear zones while
		// stationary, including terrain edits and newly placed buildings.
		bool const resample = anchored && groundChanged &&
			isWithinDirtyRegion(ri->position_x,ri->position_z);
		if (outsideCircle || !ri->floraAllowed || resample)
		{
			if (outsideCircle)
			{
				const Vector oldPosition (ri->position_x, 0.f, ri->position_z);

				//-- flora fell out of circle, so mirror its position in its old circle into the new circle
				position = oldPosition - m_oldOrigin;
				position = -position;
				position += newOrigin;

				radialNode->setPosition (position);
				ri->position_x=position.x;
				ri->position_z=position.z;
			}

			//-- figure out if a piece is supposed to go there
			if (ri->hasFlora && !anchored)
			{
				needsHeightSet = outsideCircle;

				radialNode->setHasFlora (false);
				ri->hasFlora=false;
			}

			if (!clearEntriesReady)
			{
				_updateClearFloraEntryVector(origin, limit);
				clearEntriesReady = true;
			}
			bool shouldCreate = !shouldClearFlora(ri->position_x, ri->position_z, mapHalfWidthInMeters);

			bool floraAllowed = false;
			if (  shouldCreate
				&& createFlora(ri->position_x, ri->position_z, radialNode, floraAllowed)
				)
			{
				DEBUG_FATAL (!floraAllowed, ("can't create flora when it's not allowed"));

				needsHeightSet = true;
				if (!anchored)
					radialNode->setHasFlora (true);
				ri->hasFlora=true;
			}
			else if (anchored && ri->hasFlora)
			{
				radialNode->setHasFlora(false);
				ri->hasFlora = false;
			}

			// Keep rejected/excluded samples cached. Terrain completion and
			// clear-zone edits explicitly invalidate the affected regions.
			if (m_marshUnderstory)
				floraAllowed = true;
			if (ri->floraAllowed!=floraAllowed)
			{
				radialNode->setFloraAllowed (floraAllowed);
				ri->floraAllowed=floraAllowed;
			}
		}

	#ifdef _DEBUG
		if (!anchored)
			_verifyRadialNodeReference(*ri);
	#endif

		//-- a building may have come to stand here after the plant
		if (ri->hasFlora && !anchored && !needsHeightSet && s_shownGround.isMarked (ri->position_x, ri->position_z) &&
			shouldClearFlora (ri->position_x, ri->position_z, mapHalfWidthInMeters))
		{
			radialNode->setHasFlora (false);
			radialNode->setFloraAllowed (false);
			ri->hasFlora = ri->floraAllowed = false;
		}

		//-- make sure the ground hasn't changed from under the object
		if (ri->hasFlora)
		{
			if (needsHeightSet || isWithinDirtyRegion(ri->position_x, ri->position_z))
			{
				bool heightSet = false;

				position = radialNode->getPosition ();

				Vector normal = Vector::unitY;
				if (radialNode->shouldFloat ())
				{
					heightSet = m_terrainAppearance.getWaterHeight (position, position.y);
					position.y += 0.05f;
				}
				else
					heightSet = m_terrainAppearance.getHeight (position, position.y, normal);

				if (heightSet)
				{
					radialNode->setPosition (position);
					radialNode->setNormal (normal);

					Transform t = radialNode->getTransform ();
					t.resetRotate_l2p ();
					t.yaw_l (position.x + position.z);
					
					if (radialNode->shouldAlignToTerrain ())
					{
						Vector vk = t.getLocalFrameK_p ();

						Vector vi = normal.cross (vk);
						if (!vi.normalize ())
							DEBUG_FATAL (true, ("couldn't normalize vector"));

						vk = vi.cross (normal);
						if (!vk.normalize ())
							DEBUG_FATAL (true, ("couldn't normalize vector"));

						t.setLocalFrameIJK_p (vi, normal, vk);
						t.reorthonormalize ();	
					}

					radialNode->setTransform (t);
					if (anchored && !radialNode->getHasFlora())
						radialNode->setHasFlora(true);

					ri->position_x=position.x;
					ri->position_z=position.z;
				}
				else if (anchored)
				{
					// A patch awaiting its terrain height must never float at y=0.
					radialNode->setHasFlora(false);
					radialNode->setFloraAllowed(false);
					ri->hasFlora = false;
					ri->floraAllowed = false;
				}
			}
		}
	#ifdef _DEBUG
		_verifyRadialNodeReference(*ri);
	#endif
	}

	m_oldOrigin = newOrigin;
}

//===================================================================
// ClientRadialFloraManagerNamespace
//===================================================================

void ClientRadialFloraManagerNamespace::debugReport ()
{
	DEBUG_REPORT_PRINT (true, ("-- ClientRadialFloraManager\n"));
	DEBUG_REPORT_PRINT (true, (" root entries = %i\n", ms_clearFloraEntryMap.size ()));

	int total = 0;
	ClearFloraEntryMap::iterator end = ms_clearFloraEntryMap.end ();
	for (ClearFloraEntryMap::iterator iter = ms_clearFloraEntryMap.begin (); iter != end; ++iter)
		total += iter->second->m_clearFloraEntryList->size ();

	DEBUG_REPORT_PRINT (true, ("total entries = %i\n", total));
}

//===================================================================
