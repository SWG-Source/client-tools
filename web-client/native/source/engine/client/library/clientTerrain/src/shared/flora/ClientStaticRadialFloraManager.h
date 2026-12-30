//===================================================================
//
// ClientStaticRadialFloraManager.h
// asommers
//
// copyright 2001, sony online entertainment
//
//===================================================================

#ifndef INCLUDED_ClientStaticRadialFloraManager_H
#define INCLUDED_ClientStaticRadialFloraManager_H

//===================================================================

#include "clientTerrain/ClientRadialFloraManager.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"

#include <vector>

//===================================================================

class ClientStaticRadialFloraManager : public ClientRadialFloraManager
{
	typedef bool (ClientProceduralTerrainAppearance:: *FindFloraFunction)(float positionX, float positionZ, ClientProceduralTerrainAppearance::StaticFloraData& data, bool& floraAllowed) const;

public:

	static void install ();
	static void remove ();

	typedef void (*RenderDetailLevelFunction) (const Object* object);
	static void setRenderDetailLevelFunction (RenderDetailLevelFunction renderDetailLevelFunction);

public:

	ClientStaticRadialFloraManager (const ClientProceduralTerrainAppearance& terrainAppearance, const bool& enabled, float minimumDistance, float const & maximumDistance, FindFloraFunction findFloraFunction);
	virtual ~ClientStaticRadialFloraManager (void);

	virtual void alter (float elapsedTime);
	virtual void draw () const;

	virtual bool collide (const Vector& start_w, const Vector& end_w, CollisionInfo& result) const;
	virtual bool approximateCollide (const Vector& start_w, const Vector& end_w, CollisionInfo& result) const;

private:

	class StaticFloraNode;
	class StaticRadialNode;

private:

	typedef std::vector<StaticFloraNode*> FloraNodeList;

private:

	virtual RadialNode* createRadialNode (const Vector& position) const;
	virtual bool        createFlora (float positionX, float positionZ, RadialNode* radialNode, bool& floraAllowed) const;
	virtual void        maximumDistanceChanged ();

private:

	ClientStaticRadialFloraManager (void);
	ClientStaticRadialFloraManager (const ClientStaticRadialFloraManager&);
	ClientStaticRadialFloraManager& operator= (const ClientStaticRadialFloraManager&);

private:

	// One entry per radial node slot, in the same order. A resting plant's alter() is known to change nothing, so it is
	// skipped until something wakes it (see StaticRadialNode::wake).
	struct PlantRest
	{
		enum State { S_awake, S_resting, S_empty };

		State state;
		float x, y, z;    // world sphere around the collision box of the level at rest
		float radius;     // 0: not known, always run the exact test

		// Compare the resting model with the current appearance.
		// A changed appearance wakes the plant.
		Appearance const * appearance;

		PlantRest () : state (S_awake), x (0.f), y (0.f), z (0.f), radius (0.f), appearance (0) {}

		bool isResting (Appearance const * const now) const { return state == S_resting && appearance == now; }
	};

	mutable std::vector<PlantRest> m_plantRest;

	mutable FloraNodeList  m_floraNodeList;

	// Models of the planet's plant kinds, asked for on arrival, one per frame.
	struct AheadKind;
	std::vector<AheadKind*> m_aheadKinds;
	int                     m_aheadFamily;
	int                     m_aheadChild;
	void                    loadNextKindAhead ();
	FindFloraFunction      m_findFloraFunction;

#ifdef _DEBUG
	mutable int            m_nextObjectId;
#endif

private:

	friend class StaticFloraNode;
	friend class StaticRadialNode;
};

//===================================================================

#endif
