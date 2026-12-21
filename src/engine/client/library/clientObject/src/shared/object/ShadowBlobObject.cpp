// ======================================================================
//
// ShadowBlobObject.cpp
// asommers
// 
// copyright 2003, sony online entertainment
//
// ======================================================================

#include "clientObject/FirstClientObject.h"
#include "clientObject/ShadowBlobObject.h"

#include "clientGraphics/RenderWorld.h"
#include "clientObject/ShadowBlobManager.h"

// ======================================================================

ShadowBlobObject::ShadowBlobObject (float const radius) : 
	Object (),
	m_radius (radius),
	m_visible(true),
	m_region()
{
	RenderWorld::addObjectNotifications (*this);

	m_region.createOriginSphere(*this, radius);
}

// ----------------------------------------------------------------------

ShadowBlobObject::~ShadowBlobObject ()
{
	if (isInWorld ())
		removeFromWorld ();

	m_region.reset();
}

// ----------------------------------------------------------------------

void ShadowBlobObject::addToWorld ()
{
	m_region.addTo(*this);
	Object::addToWorld ();
}

// ----------------------------------------------------------------------

void ShadowBlobObject::removeFromWorld ()
{
	m_region.removeFrom(*this);
	Object::removeFromWorld ();
}

// ----------------------------------------------------------------------

void ShadowBlobObject::setRegionOfInfluenceEnabled (const bool enabled) const
{
	if (isActive ())
	{
		if (enabled && m_visible)
			ShadowBlobManager::enableShadowBlobObject (*this);
		else
			ShadowBlobManager::disableShadowBlobObject (*this);
	}
}

// ----------------------------------------------------------------------

float ShadowBlobObject::getRadius () const
{
	return m_radius;
}

// ----------------------------------------------------------------------

bool ShadowBlobObject::isVisible () const
{
	return m_visible;
}

// ----------------------------------------------------------------------

void ShadowBlobObject::setVisible (bool visible)
{
	m_visible = visible;
}

// ======================================================================
