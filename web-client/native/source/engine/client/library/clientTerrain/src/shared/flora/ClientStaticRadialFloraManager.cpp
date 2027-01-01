//===================================================================
//
// ClientStaticRadialFloraManager.cpp
// asommers 9-11-2000
//
// copyright 2000, verant interactive
//
//===================================================================

#include "clientTerrain/FirstClientTerrain.h"
#include "clientTerrain/ClientStaticRadialFloraManager.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/RenderWorld.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include "clientObject/DetailAppearance.h"
#include "clientObject/MeshAppearance.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"
#include "sharedCollision/BoxExtent.h"
#include "sharedCollision/CollideParameters.h"
#include "sharedCollision/CollisionInfo.h"
#include "sharedCollision/Extent.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/Profiler.h"
#include "sharedFile/AsynchronousLoader.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/PointerDeleter.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/VoidBindSecond.h"
#include "sharedFoundation/VoidMemberFunction.h"
#include "sharedObject/AlterResult.h"
#include "sharedObject/AppearanceTemplate.h"
#include "sharedObject/AppearanceTemplateList.h"
#include "sharedObject/Object.h"
#include "sharedRandom/Random.h"
#include "sharedTerrain/ConfigSharedTerrain.h"
#include "sharedUtility/FileName.h"

#include <algorithm>
#include <string>
#include <vector>
#include <cstdio>
#include <cstring>
#include <cmath>

namespace
{
	bool isMarshPlant(char const * name)
	{
		// Exact templates only. Rori's other non-collidable children include
		// particles, trees, rocks and large ground patches.
		static char const * const names[] =
		{
			"swmp_shor_cattail_sm.apt", "swmp_shor_cattail_med.apt",
			"swmp_shor_cattail_lg.apt", "swmp_shor_cattail_cluster.apt",
			"fern_giantfern.apt", "fern_groundfern.apt", "fern_medfern_blue.apt"
		};
		if (name)
			for (size_t i=0; i<sizeof(names)/sizeof(names[0]); ++i)
				if (_stricmp(name,names[i]) == 0)
					return true;
		return false;
	}

	// Keep additional plants out of the global sequence used by stock flora.
	float marshNoise(float x, float z)
	{
		uint32 s = static_cast<uint32>(static_cast<int>(floorf(x * 16.f))) * 0x9e3779b1u;
		s ^= static_cast<uint32>(static_cast<int>(floorf(z * 16.f))) * 0x85ebca77u;
		s ^= s >> 16;
		s *= 0x7feb352du;
		s ^= s >> 15;
		return static_cast<float>(s & 0xffffu) / 65535.f;
	}
}

//===================================================================

namespace
{
	bool s_loadKindsAhead = true;

	// The model file of a plant kind, chosen as StaticFloraNode does.
	std::string getPlantFile (char const * const name)
	{
		FileName baseName (FileName::P_appearance, name);
		baseName.stripPathAndExt ();

		static char const * const extensions [] = { "apt", "sat", "prt" };
		for (int i = 0; i < 3; ++i)
		{
			FileName const fileName (FileName::P_appearance, baseName, extensions [i]);
			if (TreeFile::exists (fileName))
				return static_cast<char const *> (fileName);
		}

		return "appearance/defaultappearance.apt";
	}
}

//===================================================================
// Keeps the model of a kind loaded, so that its first plant does not wait
// for files in the middle of a frame. Creates no plant and draws no random
// number.

struct ClientStaticRadialFloraManager::AheadKind
{
	std::string const          fileName;
	AppearanceTemplate const * appearanceTemplate;

	explicit AheadKind (std::string const & file) :
		fileName (file),
		appearanceTemplate (0)
	{
		if (AsynchronousLoader::isEnabled ())
			AsynchronousLoader::add (fileName.c_str (), load, this);
		else
			load (this);
	}

	~AheadKind ()
	{
		if (appearanceTemplate)
			AppearanceTemplateList::release (appearanceTemplate);
		else
			AsynchronousLoader::remove (load, this);
	}

	static void load (void * const data)
	{
		AheadKind * const kind = static_cast<AheadKind *> (data);
		kind->appearanceTemplate = AppearanceTemplateList::fetch (kind->fileName.c_str ());
	}

private:

	AheadKind (AheadKind const &);
	AheadKind & operator= (AheadKind const &);
};

//===================================================================

class ClientStaticRadialFloraManager::StaticFloraNode
{
public:

	explicit StaticFloraNode (const ClientProceduralTerrainAppearance::StaticFloraData& staticFloraData);
	~StaticFloraNode ();

	const ClientProceduralTerrainAppearance::StaticFloraData& getStaticFloraData () const;
	Appearance* createAppearance () const;
	void        destroyAppearance (Appearance* appearance) const;

private:

	typedef std::vector<Appearance*> AppearanceList;

private:

	StaticFloraNode ();                                   //lint -esym(754, StaticFloraNode::StaticFloraNode)
	StaticFloraNode (const StaticFloraNode&);             //lint -esym(754, StaticFloraNode::StaticFloraNode)
	StaticFloraNode& operator= (const StaticFloraNode&);  //lint -esym(754, StaticFloraNode::operator=)

private:

	const ClientProceduralTerrainAppearance::StaticFloraData m_staticFloraData;
	mutable AppearanceList                                   m_appearanceList;
	const AppearanceTemplate*                                m_appearanceTemplate;

	const AppearanceTemplate* fetchAppearanceTemplate () const;
};

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::StaticFloraNode::StaticFloraNode (const ClientProceduralTerrainAppearance::StaticFloraData& staticFloraData) :
	m_staticFloraData (staticFloraData),
	m_appearanceTemplate (0)
{
	m_appearanceTemplate = fetchAppearanceTemplate ();
}

//-------------------------------------------------------------------

const AppearanceTemplate* ClientStaticRadialFloraManager::StaticFloraNode::fetchAppearanceTemplate () const
{
	ClientProceduralTerrainAppearance::StaticFloraData const & staticFloraData = m_staticFloraData;
	const AppearanceTemplate* appearanceTemplate = 0;
	bool found = false;

	FileName baseName (FileName::P_appearance, staticFloraData.familyChildData->appearanceTemplateName);
	baseName.stripPathAndExt ();

	FileName aptName (FileName::P_appearance, baseName, "apt");
	if (TreeFile::exists (aptName))
		appearanceTemplate = AppearanceTemplateList::fetchWorld (aptName, found);
	else
	{
		FileName satName (FileName::P_appearance, baseName, "sat");
		if (TreeFile::exists (satName))
			appearanceTemplate = AppearanceTemplateList::fetch (satName);
		else
		{
			FileName prtName (FileName::P_appearance, baseName, "prt");
			if (TreeFile::exists (prtName))
				appearanceTemplate = AppearanceTemplateList::fetch (prtName);
			else
			{
				DEBUG_WARNING (true, ("ClientStaticRadialFloraManager: could not open appearance template %s", staticFloraData.familyChildData->appearanceTemplateName));
				appearanceTemplate = AppearanceTemplateList::fetch ("appearance/defaultappearance.apt");
			}
		}
	}

	return appearanceTemplate;
}

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::StaticFloraNode::~StaticFloraNode ()
{
	while (!m_appearanceList.empty())
	{
		delete (m_appearanceList.back());
		m_appearanceList.pop_back ();
	}

	if (m_appearanceTemplate)
	{
		AppearanceTemplateList::release (m_appearanceTemplate);
		m_appearanceTemplate = 0;
	}
}

//-------------------------------------------------------------------

const ClientProceduralTerrainAppearance::StaticFloraData& ClientStaticRadialFloraManager::StaticFloraNode::getStaticFloraData () const
{
	return m_staticFloraData;
}

//-------------------------------------------------------------------

Appearance* ClientStaticRadialFloraManager::StaticFloraNode::createAppearance () const
{
	Appearance* appearance = 0;

	if (m_appearanceList.empty())
	{
		//-- create one
		appearance = m_appearanceTemplate->createAppearance ();
	}
	else
	{
		//-- just take a new one off the list or create it
		appearance = m_appearanceList.back();
		m_appearanceList.pop_back();
	}

	return appearance;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticFloraNode::destroyAppearance (Appearance* appearance) const
{
	if (appearance && appearance->getAppearanceTemplate () != m_appearanceTemplate)
		delete appearance;
	else
		m_appearanceList.push_back(appearance);
}

//===================================================================

class ClientStaticRadialFloraManager::StaticRadialNode : public ClientRadialFloraManager::RadialNode
{
public:

	// DetailAppearance calls its owner's scheduleForAlter() when it starts a detail change (preRender) and when it
	// creates a level while the owner is scheduled. Both must also wake the plant for the manager's own alter.
	class PlantObject : public Object
	{
	public:

		explicit PlantObject (StaticRadialNode& node) : Object (), m_node (node) {}
		virtual void scheduleForAlter () { m_node.wake (); Object::scheduleForAlter (); }

	private:

		PlantObject (const PlantObject&);
		PlantObject& operator= (const PlantObject&);

		StaticRadialNode& m_node;
	};

public:

	Object* const m_object;        //lint !e1925  //-- public data member
	float         deltaDirection;  //lint !e1925  //-- public data member
	float         scale;           //lint !e1925  //-- public data member

public:

	StaticRadialNode ();
	virtual ~StaticRadialNode ();

	virtual void             enabledChanged ();
	virtual const Vector     getPosition () const;
	virtual void             setPosition (const Vector& position);
	virtual bool             shouldFloat () const;
	virtual bool             shouldAlignToTerrain () const;
	virtual const Transform& getTransform () const;
	virtual void             setTransform (const Transform& transform);
	virtual void             setHasFlora (bool hasFlora);
	virtual float            alter (float deltaTime);

	void                     draw () const;

	void                     setSlot (int slot) { m_slot = slot; }
	void                     wake ();
	PlantRest::State         getRest (float alterResult) const;
	void                     getPickBounds (PlantRest& rest) const;

	StaticFloraNode*         getStaticFloraNode ();
	const StaticFloraNode*   getStaticFloraNode () const;
	void                     setStaticFloraNode (StaticFloraNode* staticFloraNode);

private:

	StaticRadialNode (const StaticRadialNode&);             //lint -esym(754, StaticRadialNode::StaticRadialNode)
	StaticRadialNode& operator= (const StaticRadialNode&);  //lint -esym(754, StaticRadialNode::operator=)

private:

	StaticFloraNode* m_staticFloraNode;
	Vector           m_oldJ;
	int              m_slot;  // index in m_plantRest, or -1 before the manager has assigned one
};

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::StaticRadialNode::StaticRadialNode () :
	ClientRadialFloraManager::RadialNode (),
	m_object (new PlantObject (*this)),
	deltaDirection (0.f),
	scale (0.f),
	m_staticFloraNode (0),
	m_oldJ (Vector::unitY),
	m_slot (-1)
{
}

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::StaticRadialNode::~StaticRadialNode ()
{
	// The manager's rest list may already be gone.
	m_slot = -1;
	delete m_object;

	m_staticFloraNode = 0;
}

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::StaticFloraNode* ClientStaticRadialFloraManager::StaticRadialNode::getStaticFloraNode ()
{
	return m_staticFloraNode;
}

//-------------------------------------------------------------------

const ClientStaticRadialFloraManager::StaticFloraNode* ClientStaticRadialFloraManager::StaticRadialNode::getStaticFloraNode () const
{
	return m_staticFloraNode;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::setStaticFloraNode (ClientStaticRadialFloraManager::StaticFloraNode* staticFloraNode)
{
	m_staticFloraNode = staticFloraNode;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::wake ()
{
	// The list is empty while the manager replaces its nodes.
	std::vector<PlantRest>& plantRest = safe_cast<ClientStaticRadialFloraManager*> (m_manager)->m_plantRest;
	if (m_slot >= 0 && static_cast<uint> (m_slot) < plantRest.size ())
		plantRest [static_cast<uint> (m_slot)].state = PlantRest::S_awake;
}

//-------------------------------------------------------------------
/**
 * Decide, right after alter() returned alterResult, whether the next alter() can be skipped.
 *
 * DetailAppearance::alter returns cms_keepNoAlter only when it is not changing level and none of its levels asked for
 * another alter; it wrote nothing in that case, and will write nothing until it starts a detail change, which wakes the
 * plant. Only a plain plant rests: nothing attached (a child schedules its topmost parent without calling the virtual
 * scheduleForAlter, so it could not wake us) and a mesh as current level. Particles, components, and a root mesh whose
 * fade draw() restarts every frame stay awake.
 */

ClientStaticRadialFloraManager::PlantRest::State ClientStaticRadialFloraManager::StaticRadialNode::getRest (float const alterResult) const
{
	if (!getHasFlora ())
		return PlantRest::S_empty;

	if (alterResult != AlterResult::cms_keepNoAlter || m_object->getNumberOfAttachedObjects () != 0) //lint !e777 // testing floats for equality
		return PlantRest::S_awake;

	Appearance const * const appearance = m_object->getAppearance ();
	DetailAppearance const * const detail = appearance ? appearance->asDetailAppearance () : 0;
	if (!detail || detail->getCurrentDetailLevel () < 0)
		return PlantRest::S_awake;

	return dynamic_cast<MeshAppearance const *> (detail->getAppearance (detail->getCurrentDetailLevel ())) ? PlantRest::S_resting : PlantRest::S_awake;
}

//-------------------------------------------------------------------
/**
 * Bound the only thing collide() can hit while this plant rests: the collision box of its current detail level.
 *
 * MeshAppearance::collide returns false, without touching the result, when the segment misses its extent. Any other
 * appearance or extent type leaves the radius 0, so the exact test always runs.
 */

void ClientStaticRadialFloraManager::StaticRadialNode::getPickBounds (PlantRest& rest) const
{
	rest.radius = 0.f;

	DetailAppearance const * const detail = m_object->getAppearance () ? m_object->getAppearance ()->asDetailAppearance () : 0;
	if (!detail || detail->getCurrentDetailLevel () < 0)
		return;

	MeshAppearance const * const mesh = dynamic_cast<MeshAppearance const *> (detail->getAppearance (detail->getCurrentDetailLevel ()));
	BoxExtent const * const extent = mesh ? dynamic_cast<BoxExtent const *> (mesh->getExtent ()) : 0;
	if (!extent)
		return;

	Vector const & scale = m_object->getScale ();
	Vector const minimum = extent->getBox ().getMin ();
	Vector const maximum = extent->getBox ().getMax ();
	Vector const half ((maximum.x - minimum.x) * 0.5f * scale.x, (maximum.y - minimum.y) * 0.5f * scale.y, (maximum.z - minimum.z) * 0.5f * scale.z);
	Vector const center_w = m_object->rotateTranslate_o2w (Vector ((maximum.x + minimum.x) * 0.5f * scale.x, (maximum.y + minimum.y) * 0.5f * scale.y, (maximum.z + minimum.z) * 0.5f * scale.z));

	rest.x = center_w.x;
	rest.y = center_w.y;
	rest.z = center_w.z;
	rest.radius = half.magnitude () * 1.01f + 0.25f;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::enabledChanged ()
{
	wake ();

	if (m_manager->isEnabled())
	{
		if (getHasFlora())
		{
			if (!m_object->isInWorld())
			{
				m_object->addToWorld ();
			}
		}
		else
		{
			if (m_object->isInWorld())
			{
				m_object->removeFromWorld();
			}
		}
	}
	else
	{
		if (getHasFlora () && m_object->isInWorld ())
		{
			m_object->removeFromWorld ();
		}
	}
}

//-------------------------------------------------------------------

const Vector ClientStaticRadialFloraManager::StaticRadialNode::getPosition () const
{
	return m_object->getPosition_w ();
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::setPosition (const Vector& position)
{
	wake ();
	m_object->setPosition_p (position);
}

//-------------------------------------------------------------------

bool ClientStaticRadialFloraManager::StaticRadialNode::shouldFloat () const
{
	NOT_NULL (m_staticFloraNode);
	return m_staticFloraNode->getStaticFloraData ().floats;
}

//-------------------------------------------------------------------

bool ClientStaticRadialFloraManager::StaticRadialNode::shouldAlignToTerrain () const
{
	NOT_NULL (m_staticFloraNode);
	return m_staticFloraNode->getStaticFloraData ().familyChildData->alignToTerrain;
}

//-------------------------------------------------------------------

const Transform& ClientStaticRadialFloraManager::StaticRadialNode::getTransform () const
{
	NOT_NULL (m_object);
	return m_object->getTransform_o2w ();
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::setTransform (const Transform& transform)
{
	NOT_NULL (m_object);
	wake ();
	m_object->setTransform_o2p (transform);
	m_oldJ = transform.getLocalFrameJ_p ();
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::setHasFlora (bool hasFlora)
{
	RadialNode::setHasFlora (hasFlora);
	wake ();

	//-- add to or remove from world
	if (m_manager->isEnabled ())
	{
		if (!getHasFlora () && m_object->isInWorld ())
			m_object->removeFromWorld ();

		if (getHasFlora () && !m_object->isInWorld ())
			m_object->addToWorld ();
	}
}

//-------------------------------------------------------------------

float ClientStaticRadialFloraManager::StaticRadialNode::alter (float time)
{
	if (!getHasFlora ())
		return AlterResult::cms_keepNoAlter;

#if 1
	if (m_object)
	{
		return m_object->alter(time);
	}
#else
	//-- sway flora
	NOT_NULL (m_staticFloraNode);
	const FloraGroup::FamilyChildData& fcd = m_staticFloraNode->getStaticFloraData()->familyChildData;

	if (fcd.shouldSway)
	{
		deltaDirection += PI_TIMES_2 * time;

		const Vector vi = m_object->getObjectFrameI_w ();
		const Vector vj = m_oldJ + (fcd.shouldSway ? (fcd.displacement * m_object->rotate_w2o (vi) * sinf (fcd.period * deltaDirection)) : Vector::zero);
		const Vector vk = m_object->getObjectFrameK_w ();

		m_object->setTransformIJK_o2p (vi, vj, vk);
	}
#endif
	return AlterResult::cms_alterNextFrame;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::StaticRadialNode::draw () const
{
	DEBUG_FATAL (getHasFlora () && !m_object->isInWorld (), ("object has flora but it's not in the world"));
	DEBUG_FATAL (!getHasFlora () && m_object->isInWorld (), ("object has flora but it's not in the world"));

	if (!getHasFlora ())
		return;

	float alpha = getAlpha();
	m_object->getAppearance ()->setAlpha (true, alpha, true, alpha);
}

//===================================================================

namespace ClientStaticRadialFloraManagerNamespace
{
	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	static inline float scurve (float t)
	{
		return ((3.0f - (2.0f * t)) * t * t);
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	static inline float computeAlpha (const float minimum, const float value, const float maximum, const float featherIn)
	{
		if (value < minimum)
			return 0.f;

		if (value > maximum)
			return 0.f;

		const float feather = featherIn * (maximum - minimum) * 0.5f;

		if (value < minimum + feather)
		{
			return (minimum == 0.f) ? 1.f : (scurve ((value - minimum) / feather));
		}
		else
			if (value > (maximum - feather))
			{
				return scurve ((maximum - value) / feather);
			}
			
		return 1.f;
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	bool ms_sparseStaticFlora = false;
	bool ms_restStillPlants = false;
	bool ms_pickPlantsByBounds = false;

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -
	/**
	 * True only if the segment certainly stays outside the sphere. The caller's radius includes a margin for rounding.
	 * Written so that a NaN gives false (run the exact test).
	 */

	static inline bool segmentMisses (const Vector& start, const Vector& end, float x, float y, float z, float radius)
	{
		float const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
		float const px = x - start.x, py = y - start.y, pz = z - start.z;
		float const lengthSquared = dx * dx + dy * dy + dz * dz;
		float const along = px * dx + py * dy + pz * dz;
		float const t = lengthSquared > 0.f && along > 0.f ? (along < lengthSquared ? along / lengthSquared : 1.f) : 0.f;
		float const ex = px - t * dx, ey = py - t * dy, ez = pz - t * dz;
		return ex * ex + ey * ey + ez * ez > radius * radius;
	}
	// Plants of this kind stand on the smallest ground tiles only. Fade them
	// out where those end when that is nearer than the chosen distance. The
	// original computes the fade from the distance alone and cuts them off.
	bool ms_fadeToGround = true;

	static inline float fadeLimit (float const distance, float const tileReach)
	{
		return ms_fadeToGround && tileReach < distance ? tileReach : distance;
	}

	bool ms_disableRender;
	bool ms_renderClearFloraEntries;
	bool ms_renderDetailLevel;
	ClientStaticRadialFloraManager::RenderDetailLevelFunction ms_renderDetailLevelFunction;
}

using namespace ClientStaticRadialFloraManagerNamespace;

#ifdef SWG_FLORA_VERIFY
// Test builds only (-DSWG_FLORA_VERIFY): runs the skipped work as well, and counts every result that differs.
namespace FloraVerify
{
	unsigned long frames, rests, badRests, alters, picks, badPicks, skipped;

	bool exact; // the old test is running, for comparison

	bool differs (CollisionInfo const & a, CollisionInfo const & b)
	{
		return std::memcmp (&a.getPoint (), &b.getPoint (), sizeof (Vector)) || std::memcmp (&a.getNormal (), &b.getNormal (), sizeof (Vector)) || a.getObject () != b.getObject ();
	}

	void rested (bool const same) { ++rests; if (!same) ++badRests; }
	void altered (bool const live) { if (live) ++alters; }
	void frame ()
	{
		if (++frames % 600 == 0)
			std::fprintf (stderr, "WebGL flora verify updates=%lu rested=%lu wrong=%lu altered=%lu picks=%lu skipped=%lu wrong=%lu\n", frames, rests, badRests, alters, picks, skipped, badPicks);
	}
}
#endif

//===================================================================

void ClientStaticRadialFloraManager::install ()
{
#ifndef _DEBUG
	// Debug keeps the object/world consistency assertions on inactive nodes.
	ms_sparseStaticFlora = ConfigFile::getKeyBool("ClientTerrain", "groundCoverBatch", true);
	if (ms_sparseStaticFlora) SwgLive::at("groundCoverBatch", ms_sparseStaticFlora);
#endif
	ms_restStillPlants = ConfigFile::getKeyBool("ClientTerrain", "restStillPlants", false);
	SwgLive::at("restStillPlants", ms_restStillPlants);
	ms_pickPlantsByBounds = ConfigFile::getKeyBool("ClientTerrain", "pickPlantsByBounds", false);
	if (ms_pickPlantsByBounds) SwgLive::at("pickPlantsByBounds", ms_pickPlantsByBounds);
	s_loadKindsAhead = ConfigFile::getKeyBool("ClientTerrain", "plantKindsAhead", true);
	ms_fadeToGround = ConfigFile::getKeyBool("ClientTerrain", "bushFadeToGround", true);
	SwgLive::at("bushFadeToGround", ms_fadeToGround);
	DEBUG_REPORT_LOG_PRINT (ConfigSharedTerrain::getDebugReportInstall (), ("ClientStaticRadialFloraManager::install\n"));
	DebugFlags::registerFlag (ms_disableRender, "ClientTerrain", "noRenderStaticFlora");
	DebugFlags::registerFlag (ms_renderDetailLevel, "ClientTerrain", "renderDetailLevel");
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::remove ()
{
	DebugFlags::unregisterFlag (ms_disableRender);
	DebugFlags::unregisterFlag (ms_renderDetailLevel);
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::setRenderDetailLevelFunction (RenderDetailLevelFunction renderDetailLevelFunction)
{
	ms_renderDetailLevelFunction = renderDetailLevelFunction;
}

//===================================================================

ClientStaticRadialFloraManager::ClientStaticRadialFloraManager (const ClientProceduralTerrainAppearance& terrainAppearance, const bool& enabled, float minimumDistance, float const & maximumDistance, FindFloraFunction findFloraFunction) :
	ClientRadialFloraManager (terrainAppearance, enabled, minimumDistance, maximumDistance),
	m_aheadKinds (),
	m_aheadFamily (0),
	m_aheadChild (0),
	m_findFloraFunction (findFloraFunction)
#ifdef _DEBUG
	, m_nextObjectId (0)
#endif
{
}

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::~ClientStaticRadialFloraManager (void)
{
	std::for_each (m_floraNodeList.begin (), m_floraNodeList.end (), PointerDeleter ());
	for (size_t i = 0; i < m_aheadKinds.size (); ++i)
		delete m_aheadKinds [i];

	m_findFloraFunction = 0;
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::maximumDistanceChanged ()
{
	// The nodes are about to be replaced; alter() assigns new slots.
	m_plantRest.clear ();

	ClientRadialFloraManager::maximumDistanceChanged ();

	std::for_each (m_floraNodeList.begin (), m_floraNodeList.end (), PointerDeleter ());
	m_floraNodeList.clear ();
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::loadNextKindAhead ()
{
	FloraGroup const & group = m_terrainAppearance.getFloraGroup ();
	for (; m_aheadFamily < group.getNumberOfFamilies (); ++m_aheadFamily, m_aheadChild = 0)
	{
		if (m_aheadChild < group.getNumberOfChildren (m_aheadFamily))
		{
			std::string const file (getPlantFile (group.getChild (m_aheadFamily, m_aheadChild++).appearanceTemplateName));
			m_aheadKinds.push_back (new AheadKind (file));
			return;
		}
	}
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::alter (float const elapsedTime)
{
	PROFILER_AUTO_BLOCK_DEFINE ("ClientStaticRadialFloraManager::alter");

	// The understory uses kinds of the same group.
	if (s_loadKindsAhead && !m_marshUnderstory && isEnabled())
		loadNextKindAhead ();

	if (m_marshUnderstory || m_stablePlacement)
	{
		// Process enable changes before sampling. Otherwise a departing node
		// can lose hasFlora before enabledChanged() detaches it from the world.
		ClientRadialFloraManager::alter(elapsedTime);
		if (!isEnabled() || !getReferenceObject())
		{
			suspendMarshGrid();
			return;
		}
	}

	if (m_terrainAppearance.getRenderedThisFrame())
	{
		//-- update the flora
		if (getReferenceObject ())
		{
			update (getReferenceObject ()->getPosition_w ());
		}

		//-- reset the extent list for the next frame
		clearRegionList ();
	}

	if (!m_marshUnderstory && !m_stablePlacement)
		ClientRadialFloraManager::alter (elapsedTime);

	if (!isEnabled())
	{
		return;
	}

	//////////////////////////////////////////////////////////////
	//-- alter the flora
	bool const trackRest = ms_restStillPlants || ms_pickPlantsByBounds;
	if (trackRest && m_plantRest.size () != m_radialNodeList.size ())
	{
		m_plantRest.assign (m_radialNodeList.size (), PlantRest ());
		for (uint i = 0; i < m_radialNodeList.size (); ++i)
			safe_cast<StaticRadialNode *>(m_radialNodeList [i].nodePointer)->setSlot (static_cast<int> (i));
	}

	RadialNodeList::const_iterator rni;
	uint slot = 0;
	for (rni=m_radialNodeList.begin();rni!=m_radialNodeList.end();++rni, ++slot)
	{
		if (ms_restStillPlants && (m_plantRest [slot].state == PlantRest::S_empty ||
			m_plantRest [slot].isResting (safe_cast<StaticRadialNode *>(rni->nodePointer)->m_object->getAppearance ())))
		{
#ifdef SWG_FLORA_VERIFY
			FloraVerify::rested (safe_cast<StaticRadialNode *>(rni->nodePointer)->alter (elapsedTime) == AlterResult::cms_keepNoAlter);
#endif
			continue;
		}
		if ((m_marshUnderstory || ms_sparseStaticFlora) && !rni->hasFlora)
			continue;
		StaticRadialNode *rn = safe_cast<StaticRadialNode *>(rni->nodePointer);
		float const alterResult = rn->alter(elapsedTime);
		if (trackRest)
		{
			PlantRest & rest = m_plantRest [slot];
			PlantRest::State const state = rn->getRest (alterResult);
			Appearance const * const appearance = rn->m_object->getAppearance ();
			if (ms_pickPlantsByBounds && state == PlantRest::S_resting && !rest.isResting (appearance))
				rn->getPickBounds (rest);
			rest.state = state;
			rest.appearance = appearance;
		}
#ifdef SWG_FLORA_VERIFY
		FloraVerify::altered (rn->getHasFlora ());
#endif
	}
#ifdef SWG_FLORA_VERIFY
	FloraVerify::frame ();
#endif
	//////////////////////////////////////////////////////////////
}

//-------------------------------------------------------------------

void ClientStaticRadialFloraManager::draw () const
{
	PROFILER_AUTO_BLOCK_DEFINE ("ClientStaticRadialFloraManager::draw");

	//-- chain up
	ClientRadialFloraManager::draw ();

	//-- if we're not enabled, don't do anything
	if (!isEnabled ())
		return;

	Vector refPosition_w;
	if (getReferenceObject())
	{
		refPosition_w=getReferenceObject()->getPosition_w();
	}
	else
	{
		const Camera& camera = ShaderPrimitiveSorter::getCurrentCamera ();
		refPosition_w=camera.getPosition_w();
	}

	//////////////////////////////////////////////////////////////
	//-- render the flora
	float const chosenLimit = m_marshUnderstory ?
		std::min(m_maximumDistance, ClientProceduralTerrainAppearance::getStaticNonCollidableFloraDistance()) : m_maximumDistance;
	float const limit = fadeLimit(chosenLimit, (m_terrainAppearance.getHighLevelOfDetailThreshold() +
		m_terrainAppearance.getLevelOfDetailThreshold()) * m_terrainAppearance.getChunkWidthInMeters());
	RadialNodeList::const_iterator rni;
	for (rni=m_radialNodeList.begin();rni!=m_radialNodeList.end();++rni)
	{
		if ((m_marshUnderstory || ms_sparseStaticFlora) && !rni->hasFlora)
			continue;
		StaticRadialNode *rn = safe_cast<StaticRadialNode *>(rni->nodePointer);

		float depth = refPosition_w.magnitudeBetween(rn->getPosition());
		float alpha = limit > m_minimumDistance ? computeAlpha(m_minimumDistance, depth, limit, 0.75f) : 0.f;
		rn->setAlpha(alpha);

		rn->draw();
	}
	//////////////////////////////////////////////////////////////

#ifdef _DEBUG
	if (ms_renderDetailLevel && ms_renderDetailLevelFunction)
	{
		RadialNodeList::const_iterator end  = m_radialNodeList.end ();
		RadialNodeList::const_iterator iter = m_radialNodeList.begin ();
		for (; iter != end; ++iter)
		{
			const StaticRadialNode* const staticRadialNode = safe_cast<const StaticRadialNode*>(iter->nodePointer);

			if (staticRadialNode->getHasFlora ())
				ms_renderDetailLevelFunction (staticRadialNode->m_object);
		}
	}
#endif
}

//-------------------------------------------------------------------

bool ClientStaticRadialFloraManager::collide (const Vector& start_w, const Vector& end_w, CollisionInfo& result) const
{
	const float length = start_w.magnitudeBetween (end_w);
	if (length <= 0.f)
		return false;

#ifdef SWG_FLORA_VERIFY
	CollisionInfo reference (result);
#endif

	result.setPoint (end_w);

	bool collided = false;

	// Skip only what cannot answer: slots without a plant, and resting plants whose collision box the segment misses.
	// The segment always ends at the current result point, exactly as the test it replaces, and the order is unchanged.
	bool useBounds = ms_pickPlantsByBounds && m_plantRest.size () == m_radialNodeList.size ();
#ifdef SWG_FLORA_VERIFY
	useBounds = useBounds && !FloraVerify::exact;
#endif

	RadialNodeList::const_iterator end  = m_radialNodeList.end ();
	RadialNodeList::const_iterator iter = m_radialNodeList.begin ();
	uint slot = 0;
	for (; iter != end; ++iter, ++slot)
	{
		if (useBounds)
		{
			PlantRest const & rest = m_plantRest [slot];
			if (rest.state == PlantRest::S_empty || (rest.isResting (safe_cast<const StaticRadialNode*>(iter->nodePointer)->m_object->getAppearance ()) && rest.radius > 0.f && segmentMisses (start_w, result.getPoint (), rest.x, rest.y, rest.z, rest.radius)))
			{
#ifdef SWG_FLORA_VERIFY
				if (rest.state == PlantRest::S_resting)
					++FloraVerify::skipped;
#endif
				continue;
			}
		}

		const StaticRadialNode* const staticRadialNode = safe_cast<const StaticRadialNode*>(iter->nodePointer);

		if (staticRadialNode->getHasFlora ())
		{
			const Vector& scale = staticRadialNode->m_object->getScale ();

			Vector start_o = staticRadialNode->m_object->rotateTranslate_w2o (start_w);
			start_o.x /= scale.x;
			start_o.y /= scale.y;
			start_o.z /= scale.z;

			Vector end_o = staticRadialNode->m_object->rotateTranslate_w2o (result.getPoint ());
			end_o.x /= scale.x;
			end_o.y /= scale.y;
			end_o.z /= scale.z;

			if (staticRadialNode->m_object->getAppearance()->collide(start_o, end_o, CollideParameters::cms_default, result))
			{
				collided = true;

				Vector point_o = result.getPoint ();
				point_o.x *= scale.x;
				point_o.y *= scale.y;
				point_o.z *= scale.z;

				result.setObject (staticRadialNode->m_object);
				result.setPoint (staticRadialNode->m_object->rotateTranslate_o2w (point_o));
				result.setNormal (staticRadialNode->m_object->rotate_o2w (result.getNormal ()));
			}
		}
	}

#ifdef SWG_FLORA_VERIFY
	if (useBounds)
	{
		FloraVerify::exact = true;
		bool const old = collide (start_w, end_w, reference);
		FloraVerify::exact = false;
		++FloraVerify::picks;
		if (old != collided || FloraVerify::differs (reference, result))
			++FloraVerify::badPicks;
	}
#endif

	return collided;
}

//-------------------------------------------------------------------

bool ClientStaticRadialFloraManager::approximateCollide (const Vector& start_w, const Vector& end_w, CollisionInfo& result) const
{
	result.setPoint (end_w);

	bool collided = false;

	RadialNodeList::const_iterator end  = m_radialNodeList.end ();
	RadialNodeList::const_iterator iter = m_radialNodeList.begin ();
	for (; iter != end; ++iter)
	{
		const StaticRadialNode* const staticRadialNode = safe_cast<const StaticRadialNode*>(iter->nodePointer);

		if (staticRadialNode->getHasFlora ())
		{
			const Vector start_o = staticRadialNode->m_object->rotateTranslate_w2o (start_w);
			const Vector end_o   = staticRadialNode->m_object->rotateTranslate_w2o (result.getPoint ());
			
			const Extent* const extent = staticRadialNode->m_object->getAppearance ()->getExtent ();
			
			float t = 1.0f;
			if (extent->intersect (start_o, end_o, &t))
			{
				collided = true;

				const Vector point_o  = Vector::linearInterpolate (start_o, end_o, t);
				
				Vector normal_o = point_o - extent->getSphere ().getCenter ();
				normal_o.normalize ();

				result.setObject (staticRadialNode->m_object);
				result.setPoint (staticRadialNode->m_object->rotateTranslate_o2w (point_o));
				result.setNormal (staticRadialNode->m_object->rotate_o2w (normal_o));
			}
		}
	}

	return collided;
}

//-------------------------------------------------------------------

bool ClientStaticRadialFloraManager::createFlora (float positionX, float positionZ, RadialNode* radialNode, bool& floraAllowed) const
{
	//-- see if flora exists at that position on the terrain
	ClientProceduralTerrainAppearance::StaticFloraData staticFloraData;
	if ((m_terrainAppearance.*m_findFloraFunction) (positionX, positionZ, staticFloraData, floraAllowed))
	{
		if (m_marshUnderstory && (staticFloraData.floats || !staticFloraData.familyChildData ||
			!isMarshPlant(staticFloraData.familyChildData->appearanceTemplateName)))
			return false;
		StaticRadialNode* const staticRadialNode = safe_cast<StaticRadialNode*> (radialNode);

		//-- find appearance if it has been created
		uint i;
		for (i = 0; i < m_floraNodeList.size (); ++i)
			if (m_floraNodeList[i]->getStaticFloraData ().familyChildData->appearanceTemplateName == staticFloraData.familyChildData->appearanceTemplateName)
				break;

		//-- we can't use an existing template, so create a new one
		if (i == m_floraNodeList.size ())
			m_floraNodeList.push_back (new StaticFloraNode (staticFloraData));

		//-- see if the radial node currently represents the object's existing appearance
		if (staticRadialNode->getStaticFloraNode () != m_floraNodeList[i])
		{
			if ((m_marshUnderstory || m_stablePlacement) && staticRadialNode->getHasFlora())
				staticRadialNode->setHasFlora(false);
			//
			//-- set the object's appearance
			//
			Object* const          object             = staticRadialNode->m_object;
			object->resetRotate_o2p ();
			object->yaw_o (positionX + positionZ);
			StaticFloraNode* const newStaticFloraNode = m_floraNodeList[i];

			//-- cache the old one
			if (object->getAppearance ())
			{
				NOT_NULL (staticRadialNode->getStaticFloraNode ());

				StaticFloraNode* const oldStaticFloraNode = staticRadialNode->getStaticFloraNode ();
				oldStaticFloraNode->destroyAppearance (object->stealAppearance ());
			}

			//-- set the new one
			Appearance * const appearance = newStaticFloraNode->createAppearance ();
			appearance->setKeepAlive (true);
			object->setAppearance (appearance);

			//-- record which appearance data we're using
			DEBUG_FATAL (i >= m_floraNodeList.size (), (""));
			staticRadialNode->setStaticFloraNode (newStaticFloraNode);
			staticRadialNode->wake ();

			if (!m_marshUnderstory && !m_stablePlacement)
			{
				const Vector scale = staticFloraData.familyChildData->shouldScale ? Vector::xyz111 * Random::randomReal (staticFloraData.familyChildData->minimumScale, staticFloraData.familyChildData->maximumScale) : Vector::xyz111;
				object->setScale (scale);
			}
		}

        if (m_stablePlacement)
        {
            if (!staticRadialNode->getHasFlora())
            {
                FloraGroup::FamilyChildData const &child=*staticFloraData.familyChildData;
                float const factor=child.shouldScale ? child.minimumScale +
                    (child.maximumScale-child.minimumScale)*stableVariation(positionX,positionZ,0xc9a19f03u) : 1.f;
                staticRadialNode->m_object->setScale(Vector::xyz111*factor);
                staticRadialNode->deltaDirection=stableVariation(positionX,positionZ,0xf8b76a41u)*PI_TIMES_2;
            }
        }
        else if (m_marshUnderstory)
        {
            FloraGroup::FamilyChildData const & child = *staticFloraData.familyChildData;
			float const factor = child.shouldScale ? child.minimumScale +
				(child.maximumScale - child.minimumScale) * marshNoise(positionX,positionZ) : 1.f;
			staticRadialNode->m_object->setScale(Vector::xyz111 * factor);
		}
		return true;
	}

	return false;
}

//-------------------------------------------------------------------

ClientStaticRadialFloraManager::RadialNode* ClientStaticRadialFloraManager::createRadialNode (const Vector& position) const
{
	const float offset = position.x + position.z;

	StaticRadialNode* const node = new StaticRadialNode;
	node->m_object->setPosition_p (position);
	node->m_object->yaw_o (offset);
	node->deltaDirection = m_stablePlacement ? 0.f : m_marshUnderstory ? marshNoise(position.x,position.z) * PI_TIMES_2 : Random::randomReal (PI_TIMES_2);
	RenderWorld::addObjectNotifications (*node->m_object);

#ifdef _DEBUG
	char buffer [100];
	sprintf (buffer, "%s_%4i", m_debugName->c_str (), ++m_nextObjectId);
	node->m_object->setDebugName (buffer);
#endif

	return node;
}

//===================================================================
