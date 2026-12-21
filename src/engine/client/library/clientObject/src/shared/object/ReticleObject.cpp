// ======================================================================
//
// ReticleObject.cpp
// asommers
// 
// copyright 2003, sony online entertainment
//
// ======================================================================

#include "clientObject/FirstClientObject.h"
#include "clientObject/ReticleObject.h"

#include "clientGraphics/RenderWorld.h"
#include "clientObject/ReticleManager.h"

// ======================================================================

ReticleObject::ReticleObject (float const radius) : 
	Object (),
	m_radius (radius),
	m_visible(true),
	m_region()
{
	RenderWorld::addObjectNotifications (*this);

	m_region.createOriginSphere(*this, radius);
}

// ----------------------------------------------------------------------

ReticleObject::~ReticleObject ()
{
	if (isInWorld ())
		removeFromWorld ();

	m_region.reset();
}

// ----------------------------------------------------------------------

void ReticleObject::addToWorld ()
{
	m_region.addTo(*this);
	Object::addToWorld ();
}

// ----------------------------------------------------------------------

void ReticleObject::removeFromWorld ()
{
	m_region.removeFrom(*this);
	Object::removeFromWorld ();
}

// ----------------------------------------------------------------------

void ReticleObject::setRegionOfInfluenceEnabled (const bool enabled) const
{
	if (isActive ())
	{
		if (enabled && m_visible)
			ReticleManager::enableReticleObject (*this);
		else
			ReticleManager::disableReticleObject (*this);
	}
}

// ----------------------------------------------------------------------

float ReticleObject::getRadius () const
{
	return m_radius;
}

// ----------------------------------------------------------------------

void ReticleObject::setRadius (float r)
{
	bool wasInWorld = isInWorld();
	if(wasInWorld)
	{		
		removeFromWorld();
	}
	m_region.createOriginSphere(*this, r);
	m_radius = r;
	if(wasInWorld)
	{	
		addToWorld();
	}
}

// ----------------------------------------------------------------------

bool ReticleObject::isVisible () const
{
	return m_visible;
}

// ----------------------------------------------------------------------

void ReticleObject::setVisible (bool visible)
{
	m_visible = visible;
}

// ======================================================================
