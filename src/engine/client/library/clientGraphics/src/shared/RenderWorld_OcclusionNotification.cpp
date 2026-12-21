// ======================================================================
//
// RenderWorld_OcclusionNotification.cpp
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/RenderWorld_OcclusionNotification.h"

#include "DpvsSceneRegistration.h"

// ======================================================================

RenderWorld::OcclusionNotification::OcclusionNotification()
: ObjectNotification()
{
}

// ----------------------------------------------------------------------

RenderWorld::OcclusionNotification::~OcclusionNotification()
{
}

// ----------------------------------------------------------------------

int RenderWorld::OcclusionNotification::getPriority() const
{
	return 5;
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::addToWorld(Object &object) const
{
	cellChanged(object, false);
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::removeFromWorld(Object &object) const
{
	DpvsSceneRegistration::detachAll(object);
}

// ----------------------------------------------------------------------

bool RenderWorld::OcclusionNotification::positionChanged(Object &object, bool dueToParentChange, const Vector& oldPosition) const
{
	UNREF(oldPosition);
	UNREF(dueToParentChange);
	transformChanged(object);
	return true;
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::rotationChanged(Object &object, bool dueToParentChange) const
{
	UNREF(dueToParentChange);
	transformChanged(object);
}

// ----------------------------------------------------------------------

bool RenderWorld::OcclusionNotification::positionAndRotationChanged(Object &object, bool dueToParentChange, const Vector& oldPosition) const
{
	UNREF(oldPosition);
	UNREF(dueToParentChange);
	transformChanged(object);
	return true;
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::cellChanged(Object &object, bool dueToParentChange) const
{
	UNREF(dueToParentChange);

	DpvsSceneRegistration::update(object, SceneVisibility::PlacementChange::Cell);
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::extentChanged(Object &object) const
{
	transformChanged(object);
}

// ----------------------------------------------------------------------

void RenderWorld::OcclusionNotification::transformChanged(Object &object) const
{
	DpvsSceneRegistration::update(object, SceneVisibility::PlacementChange::Transform);
}

// ======================================================================
