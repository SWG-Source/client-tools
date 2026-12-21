// ======================================================================
//
// RenderWorld_CellNotification.cpp
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/RenderWorld_CellNotification.h"

#include "DpvsSceneRegistration.h"

// ======================================================================

RenderWorld::CellNotification::CellNotification()
{
}

// ----------------------------------------------------------------------

RenderWorld::CellNotification::~CellNotification()
{
}

// ----------------------------------------------------------------------

void RenderWorld::CellNotification::addToWorld(Object &object) const
{
	transformChanged(object);

	DpvsSceneRegistration::attachCellContents(object);
}

// ----------------------------------------------------------------------

void RenderWorld::CellNotification::removeFromWorld(Object &object) const
{
	DpvsSceneRegistration::detachCellContents(object);
}

// ----------------------------------------------------------------------

bool RenderWorld::CellNotification::positionChanged(Object &object, bool dueToParentChange, const Vector& oldPosition) const
{
	UNREF(oldPosition);
	UNREF(dueToParentChange);
	transformChanged(object);
	return true;
}

// ----------------------------------------------------------------------

void RenderWorld::CellNotification::rotationChanged(Object &object, bool dueToParentChange) const
{
	UNREF(dueToParentChange);
	transformChanged(object);
}

// ----------------------------------------------------------------------

bool RenderWorld::CellNotification::positionAndRotationChanged(Object &object, bool dueToParentChange, const Vector& oldPosition) const
{
	UNREF(oldPosition);
	UNREF(dueToParentChange);
	transformChanged(object);
	return true;
}

// ----------------------------------------------------------------------

void RenderWorld::CellNotification::transformChanged(Object &object) const
{
	DpvsSceneRegistration::updateCellTransform(object);
}

// ======================================================================
